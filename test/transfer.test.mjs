// A real loopback controller with ephemeral accounts and an in-memory database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const original={id:'Editor',role:'employee',department:'内容部',agents:['main'],roles:['review']};
const next={...original,id:'Editor-QA',department:'质检部',agents:[],roles:['review']};
const path='users/'+original.id+'/transfer';
const proposal=path+'/preview';
const approve=({version,confirmation,next,id})=>({...next,version,confirmation,confirmId:id});

async function fixture(t){
  const admin=key(),worker=key();
  const {pool,server}=createPoolServer({file:':memory:',admin,workers:{mini:worker},accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,token=admin,status=200){
    const response=await fetch(base+route,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),
      signal:AbortSignal.timeout(5000)});
    assert.equal(response.headers.get('cache-control'),'no-store');
    const data=await response.json();
    assert.equal(response.status,status,route+' '+(data.error??''));
    return data;
  }
  const issue=async data=>(await api('users',data,admin,201)).token;
  const employee=await issue(original);
  const job=()=>api('jobs',{agent:'main',prompt:'原部门任务内容'},employee,201);
  const audits=async()=>(await api('audit/history?action='+path)).rows;
  return {api,admin,worker,pool,employee,issue,job,audits};
}

test('transfers retire old authority and its queue without reassigning old private work or department files',async t=>{
  const {api,admin,pool,employee,job,audits}=await fixture(t);
  const queued=await job();
  const file=await api('files',{name:'原部门资料.txt',kind:'file',data:Buffer.from('部门原文').toString('base64')},employee,201);
  const draft=randomUUID();
  await api('drafts/'+draft+'/save',{title:'原账号草稿',prompt:'原账号指令',agent:'main',byRole:false,
    knowledge:[],revision:0,missing:0},employee,201);
  const review=await api(proposal,{...next,roles:['review','review']});
  assert.deepEqual(review.next,next);
  assert.equal(review.impact.queued,1);
  assert.equal(review.impact.files,1);
  assert.equal(review.impact.drafts,1);
  assert.ok(!Object.hasOwn(review,'token'));
  assert.deepEqual(await audits(),[]);
  assert.ok(pool.access.active(original.id));
  assert.equal(pool.access.identity(next.id),null);
  const result=await api(path,approve(review));
  assert.equal(result.id,next.id);
  assert.deepEqual(result.impact,review.impact);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(result.token));
  await api('state',undefined,employee,401);
  await api(path,approve(review),admin,404);
  await api('users',original,admin,409);
  assert.equal(pool.get(queued.id).status,'cancelled');
  assert.equal(pool.access.read(master,file.id).owner,original.id);
  assert.equal(pool.sql('SELECT content FROM job_drafts WHERE id=?').get(draft).content,null);
  const state=await api('state',undefined,result.token);
  assert.deepEqual(state.user,{...next,revision:1});
  assert.deepEqual(state.jobs,[]);
  assert.deepEqual(state.files,[]);
  await api('jobs/'+queued.id,undefined,result.token,404);
  await api('drafts/'+draft,undefined,result.token,404);
  await api('jobs',{agent:'main',prompt:'无权派发'},result.token,403);
  await api('jobs',{agent:'review',byRole:true,prompt:'质检任务'},result.token,201);
  const rows=await audits();
  assert.equal(rows.length,1);
  assert.equal(rows[0].actor,'admin');
  assert.equal(rows[0].target,'Editor → Editor-QA · employee');
  for(const text of [employee,result.token,review.confirmation,'原部门任务内容','原账号指令','原部门资料'])
    assert.ok(!JSON.stringify(rows).includes(text));
});

test('only authorized admins can transfer, grants and role elevation are checked before issuing credentials',async t=>{
  const {api,admin,worker,employee,issue}=await fixture(t);
  const operator=await issue({id:'ops',role:'operator'}),viewer=await issue({id:'reader',role:'viewer'});
  const manager=await issue({id:'people',role:'admin'}),peer=await issue({id:'other',role:'admin'});
  const review=await api(proposal,next,manager);
  const changes=approve(review);
  for(const who of [operator,viewer,employee,worker]){
    const expected=who===worker?401:403;
    await api(proposal,next,who,expected);
    await api(path,changes,who,expected);
  }
  for(const id of ['people','admin','other'])await api('users/'+id+'/transfer/preview',next,manager,403);
  await api('users/people/transfer/preview',next,peer,403);
  await api('users/editor/transfer/preview',next,manager,404);
  const elevate={id:'director',role:'admin',department:'',agents:[],roles:[]};
  await api(proposal,elevate,manager,403);
  await api(proposal,{...elevate,agents:['main']},admin,400);
  await api(proposal,{...next,id:'EDITOR'},admin,409);
  await api(proposal,{...next,department:original.department},admin,400);
  await api(proposal,{...next,roles:[]},admin,400);
  await api(proposal,{...next,department:admin},admin,400);
  await api(proposal,{...next,version:1},admin,400);
  await api(proposal+'?name=x',next,admin,400);
  await api(path,{...changes,confirmId:'editor'},manager,400);
  await api(path,{...changes,unrelated:true},manager,400);
  await api(path,changes,admin,409);
  const promoted=await api(path,approve(await api(proposal,elevate)));
  assert.equal((await api('state',undefined,promoted.token)).user.role,'admin');
  await api('users/director/transfer/preview',next,manager,403);
  const demoted=await api('users/director/transfer',approve(await api('users/director/transfer/preview',next)));
  await api('state',undefined,promoted.token,401);
  assert.deepEqual((await api('state',undefined,demoted.token)).user,{...next,revision:1});
});

test('preview is bound to the action, destination, work and credential version, and a late ID collision is harmless',async t=>{
  const {api,admin,issue,job,employee,pool,audits}=await fixture(t);
  const review=await api(proposal,next);
  const changes=approve(review);
  const old='users/Editor/';
  const lifecycle=await api(old+'lifecycle');
  await api(path,{...changes,confirmation:lifecycle.confirmation},admin,409);
  await api(old+'revoke',{confirmId:original.id,version:1,confirmation:changes.confirmation},admin,409);
  for(const changed of [{id:'another'},{department:'其他部'},{agents:['main']},{roles:['other']}])
    await api(path,{...changes,...changed},admin,409);
  const queued=await job();
  await api(path,changes,admin,409);
  const beforeRotate=approve(await api(proposal,next));
  const rotated=await api(old+'rotate',{confirmId:original.id,version:1});
  await api(path,beforeRotate,admin,409);
  await api('state',undefined,employee,401);
  const beforeCollision=approve(await api(proposal,next));
  await issue({id:next.id.toLowerCase(),role:'viewer'});
  await api(path,beforeCollision,admin,409);
  await api('state',undefined,rotated.token);
  assert.equal(pool.get(queued.id).status,'queued');
  assert.deepEqual(await audits(),[]);
});

test('the directory is rechecked at confirmation and archived entries cannot receive new grants',async t=>{
  const {api,admin,employee,audits}=await fixture(t);
  const dept={id:next.department,name:'质量管理',description:'',revision:0,archived:false};
  const position={...dept,department:next.department,id:'review',name:'复核'};
  await api('organization/departments',dept);
  await api('organization/positions',position);
  const before=approve(await api(proposal,next));
  await api('organization/positions',{...position,revision:1,archived:true});
  await api(path,before,admin,409);
  await api('users',next,admin,409);
  const other={...position,department:original.department,id:'retired'};
  await api('organization/positions',other);
  await api('organization/positions',{...other,revision:1,archived:true});
  await api('users/Editor/scope/preview',{agents:['main'],roles:['retired'],revision:1},admin,409);
  const agentOnly={...next,agents:['main'],roles:[]};
  const direct=approve(await api(proposal,agentOnly));
  await api('organization/departments',{...dept,revision:1,archived:true});
  await api(path,direct,admin,409);
  await api('users',agentOnly,admin,409);
  await api('files',{name:'资料.txt',kind:'file',department:next.department,data:'YQ=='},admin,409);
  assert.deepEqual(await audits(),[]);
  assert.deepEqual((await api('state',undefined,employee)).user,{...original,revision:1});
});

test('display names are administrator-only metadata, allow duplicates and never change identity, work or audit references',async t=>{
  const {api,admin,pool,employee,issue,job}=await fixture(t);
  const queued=await job(),profile='users/Editor/profile',label='合成小张';
  const manager=await issue({id:'people',role:'admin',displayName:label});
  const peer=await issue({id:'peer',role:'admin'});
  const ops=await issue({id:'ops',role:'operator'});
  const viewer=await issue({id:'reader',role:'viewer'});
  const row=async id=>(await api('state')).users.find(u=>u.id===id);
  const before=await api('users/Editor/lifecycle');
  assert.equal((await row('Editor')).profileRevision,0);
  assert.equal((await row('people')).profileRevision,1);
  const edit={displayName:label,revision:0};
  for(const who of [viewer,ops,employee])await api(profile,edit,who,403);
  for(const id of ['admin','people','peer'])await api('users/'+id+'/profile',edit,manager,403);
  await api('users/peer/profile',{...edit,displayName:'同事'},admin);
  await api('users/people/profile',{...edit,revision:1},peer,403);
  await api('users/editor/profile',edit,admin,404);
  await api(profile+'?role=admin',edit,admin,400);
  await api(profile,{...edit,role:'admin'},admin,400);
  for(const displayName of [null,{},123,'多\n行','格式\u200d不对','\ud800','有空格 ','长'.repeat(65),employee,'user@example.org']){
    await api(profile,{...edit,displayName},admin,400);
    await api('users',{...next,displayName},admin,400);
    await api(proposal,{...next,displayName},admin,400);
  }
  assert.deepEqual(await api(profile,edit,manager),{id:original.id,displayName:label,revision:1});
  assert.equal((await api('state')).users.filter(u=>u.displayName===label).length,2);
  assert.deepEqual(pool.access.identity(original.id),{...original,revision:1});
  assert.equal(pool.get(queued.id).status,'queued');
  assert.deepEqual(await api('users/Editor/lifecycle'),before);
  for(const who of [employee,ops,viewer])assert.ok(!JSON.stringify(await api('state',undefined,who)).includes(label));
  assert.ok(!JSON.stringify(pool.access.users()).includes(label));
  const audit=await api('audit/history?action='+profile);
  assert.equal(audit.rows.length,1);
  assert.equal(audit.rows[0].target,original.id);
  assert.ok(!JSON.stringify(await api('audit')).includes(label));
  await api(profile,{displayName:'',revision:1},admin);
  await api(profile,edit,manager,409);
  assert.equal((await row(original.id)).displayName,'');
  assert.equal((await row(original.id)).profileRevision,2);
  assert.equal(pool.get(queued.id).status,'queued');
  await api('state',undefined,employee);
});

test('display name changes invalidate transfer previews, and an audit error rolls the name back',async t=>{
  const {api,admin,pool}=await fixture(t);
  const profile='users/Editor/profile',displayName='林测试',edit={displayName,revision:0};
  const proposed={...next,displayName};
  const before=approve(await api(proposal,proposed));
  pool.db.exec("CREATE TRIGGER block BEFORE INSERT ON audits WHEN NEW.action='users/Editor/profile' BEGIN SELECT RAISE(ABORT,'injected'); END");
  await api(profile,edit,admin,500);
  pool.db.exec('DROP TRIGGER block');
  await api(profile,edit);
  await api(path,before,admin,409);
  const confirmed=approve(await api(proposal,proposed));
  await api(path,{...confirmed,displayName:'换人'},admin,409);
  const {token}=await api(path,confirmed);
  await api(profile,{...edit,revision:1},admin,404);
  const row=(await api('state')).users.find(u=>u.id===next.id);
  assert.equal(row.displayName,displayName);
  assert.equal(row.profileRevision,1);
  assert.ok(!JSON.stringify(await api('state',undefined,token)).includes(displayName));
  assert.ok(!JSON.stringify(await api('audit')).includes(displayName));
});

test('failures while creating the new identity or auditing roll back the entire transfer',async t=>{
  const {pool,api,admin,job,employee,audits}=await fixture(t);
  const queued=await job();
  const before=await api(proposal,next);
  for(const trigger of ["members WHEN NEW.id='Editor-QA'","audits WHEN NEW.action='users/Editor/transfer'"]){
    pool.db.exec("CREATE TRIGGER block BEFORE INSERT ON "+trigger+" BEGIN SELECT RAISE(ABORT,'injected'); END");
    await api(path,approve(before),admin,500);
    pool.db.exec('DROP TRIGGER block');
    assert.deepEqual(await api(proposal,next),before);
    assert.equal(pool.get(queued.id).status,'queued');
    assert.equal(pool.access.identity(next.id),null);
    await api('state',undefined,employee);
    assert.deepEqual(await audits(),[]);
  }
  await api(path,approve(before));
});
