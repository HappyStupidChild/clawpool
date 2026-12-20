// Real authenticated loopback controller, synthetic inventory, no CLI, model or hardware calls.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const day=86400000;
const token=()=>randomBytes(32).toString('base64url');
const brief={id:'brief',description:'Prepare internal summary',agent:'editor',nodes:['alpha'],approval:false};
const guarded={...brief,id:'guarded',desktop:true,approval:true};
const input=(requestId,capability='brief')=>({requestId,capability,prompt:'sample document'});
const jobs='v1/jobs',catalog='v1/capabilities';
const item=job=>jobs+'/'+job.id;

async function fixture(t){
  let now=Date.UTC(2026,0,1,12);
  const admin=token(),workers={alpha:token(),beta:token()};
  const {server,pool,apps}=createPoolServer({admin,workers,clock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(path,body,key=admin,status=200) {
    const res=await fetch(url+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),redirect:'error',
      headers:{authorization:'Bearer '+key,'content-type':'application/json'}});
    const data=await res.json();
    const allowed=Array.isArray(status)?status:[status];
    assert.ok(allowed.includes(res.status),path+' '+res.status+' '+(data.error||''));
    return data;
  }
  const worker=(id,op,fields={})=>call('worker/'+op,{id,instance:'proc-'+id,...fields},workers[id]);
  const beat=(id='alpha',eligible=true)=>worker(id,'heartbeat',{
    agents:['main','editor'],tags:['private'],slots:3,mock:false,cpu:0,memory:10,running:[],
    machine:{fingerprint:(id==='alpha'?'a':'b').repeat(64),ready:true,gateway:true,managed:true,checkedAt:now,
      hostname:'private-host',skills:[],agents:[{id:'main',skills:[]},{id:'editor',skills:[{name:'copy.edit',enabled:true,eligible}]}]}
  });
  await beat();
  await beat('beta');
  const claim=async(id='alpha')=>(await worker(id,'claim')).job;
  const finish=(job,ok=true)=>worker('alpha','finish',{jobId:job.id,lease:job.lease,ok,usage:{total:11},
    output:ok?'task result':'private execution error'});
  const issue=async(id='sales',extra={},key=admin,status=201)=>(await call('apps',{
    id,name:'Office',capabilities:[brief,guarded],...extra
  },key,status)).token;
  const member=async role=>(await call('users',{id:role+'-01',role,department:'news',agents:['main']},admin,201)).token;
  const submit=(key,fields,status=201)=>call(jobs,fields,key,status);
  const read=(key,job,status=200)=>call(item(job),undefined,key,status);
  const decide=(job,verb='approve',key=admin,status=200,id='sales')=>
    call('apps/'+id+'/jobs/'+job.id+'/'+verb,{},key,status);
  const advance=ms=>{now+=ms;pool.expire();};
  return {call,issue,member,admin,workers,apps,beat,claim,finish,submit,read,decide,advance};
}

test('application grants are admin-only, scoped and validated, and no key enters state or audit',async t=>{
  const {issue,call,member,admin,workers,submit,decide}=await fixture(t);
  const key=await issue();
  assert.match(key,/^cp_[A-Za-z0-9_-]{43}$/);
  const job=await submit(key,input('gate','guarded'));
  await issue('SALES',{},admin,409);
  for(const cap of [{...guarded,approval:false},{...brief,nodes:[]},{...brief,nodes:['unknown']},
    {...brief,nodes:['alpha','alpha']},{...brief,timeoutSec:0},{...brief,other:1}]){
    await issue('invalid',{capabilities:[cap]},admin,400);
  }
  for(const config of [{maxActive:0},{dailyLimit:-1},{days:0},{capabilities:[]},
    {capabilities:[brief,{...brief,id:'BRIEF'}]},{token:'client-supplied'}]){
    await issue('invalid',config,admin,400);
  }
  for(const role of ['operator','viewer','employee']){
    const user=await member(role);
    const snapshot=await call('state',undefined,user);
    assert.equal(snapshot.apps,undefined);
    assert.equal(snapshot.appApprovals,undefined);
    await issue('bad',{},user,403);
    await call('apps/sales/rotate',{days:1},user,403);
    await call('apps/sales/revoke',{},user,403);
    await decide(job,'approve',user,403);
    await call(catalog,undefined,user,401);
  }
  await call(catalog,undefined,admin,401);
  await call(catalog,undefined,workers.alpha,401);
  await call('state',undefined,key,401);
  await call('apps/sales/rotate',{days:5},key,401);
  await call('commands',{kind:'probe',nodes:['alpha']},key,401);
  for(const data of [await call('state'),await call('audit')]){
    assert.ok(!JSON.stringify(data).includes(key));
  }
});

test('app idempotency is atomic, local to one app, and cannot change the authorized routing',async t=>{
  const {issue,call,submit,claim,finish,read}=await fixture(t);
  const one=await issue(),two=await issue('secondary');
  const body=input('one');
  const received=await Promise.all([submit(one,body,[200,201]),submit(one,body,[200,201])]);
  assert.equal(received[0].id,received[1].id);
  assert.deepEqual(received.map(x=>x.duplicate).sort(),[false,true]);
  const second=await submit(two,body);
  assert.notEqual(second.id,received[0].id);
  await submit(one,{...body,prompt:'changed'},409);
  await submit(one,{...body,capability:'guarded'},409);
  await submit(one,{...body,capability:'not-authorized'},403);
  for(const bad of [{agent:'main'},{pin:'beta'},{desktop:true},{byRole:true},{skill:'other'},{approval:false},
    {requestId:'../invalid'},{prompt:' '},{prompt:'x'.repeat(16001)}]){
    await submit(one,{...body,...bad},400);
  }
  await read(one,second,404);
  await call(item(second)+'/cancel',{},one,404);
  await call(item(second)+'/cancel',{id:'unexpected'},two,400);
  assert.equal((await call(item(second)+'/cancel',{},two)).status,'cancelled');
  assert.equal(await claim('beta'),null);
  const job=await claim();
  assert.equal(job.id,received[0].id);
  assert.equal(job.agent,'editor');
  await call(item(job)+'/cancel',{},one,409);
  await finish(job);
  const result=await read(one,job);
  assert.equal(result.output,'task result');
  assert.equal(result.status,'succeeded');
  await read(two,job,404);
  const data=JSON.stringify([result,await call(catalog,undefined,one)]);
  assert.doesNotMatch(data,/private-host|editor|alpha|sample document|"prompt"|"lease"|"node"/);
  assert.equal((await call('state')).jobs.length,2);
});

test('approval and rejection protect desktop work, including after same-role scheduling',async t=>{
  const {issue,call,submit,claim,finish,read,decide,beat,admin}=await fixture(t);
  const route={...guarded,agent:'office',byRole:true,skill:'copy.edit',tag:'private'};
  for(const n of ['alpha','beta']){
    for(const a of ['main','editor'])await call('nodes/'+n+'/agents/'+a,{paused:false,limit:null,roles:['office']});
  }
  const key=await issue('sales',{capabilities:[route]});
  const availability=async()=>(await call(catalog,undefined,key)).capabilities[0].availability;
  assert.equal(await availability(),'ready');
  const job=await submit(key,input('first','guarded'));
  const other=await submit(key,input('second','guarded'));
  assert.equal(job.status,'pending');
  assert.equal((await call('state')).appApprovals.length,2);
  assert.equal(await claim(),null);
  await decide(job,'approve',admin,409,'wrong');
  await decide(job);
  await decide(job,'reject',admin,409);
  await decide(other);
  assert.equal((await read(key,job)).status,'queued');
  await beat('alpha',false);
  assert.equal(await availability(),'unavailable');
  assert.equal(await claim(),null);
  assert.equal(await claim('beta'),null);
  await beat();
  const lease=await claim();
  assert.equal(lease.agent,'editor');
  assert.equal(await availability(),'busy');
  assert.equal(await claim(),null);
  await finish(lease);
  await finish(await claim());
  const reject=await submit(key,input('third','guarded'));
  await decide(reject,'reject');
  assert.equal((await read(key,reject)).status,'cancelled');
  assert.equal((await call('state')).appApprovals.length,0);
});

test('unfinished limits include pending, running and queued, while daily limits reset at UTC midnight',async t=>{
  const {issue,submit,call,claim,finish,advance,beat,decide}=await fixture(t);
  const key=await issue('sales',{maxActive:1,dailyLimit:2});
  const limits=async()=>(await call(catalog,undefined,key)).limits;
  const body=input('first','guarded');
  const first=await submit(key,body);
  await submit(key,input('second'),429);
  await decide(first);
  await submit(key,input('second'),429);
  const lease=await claim();
  await submit(key,input('second'),429);
  assert.equal((await submit(key,body,200)).id,lease.id);
  await finish(lease);
  const second=await submit(key,input('second'));
  await call(item(second)+'/cancel',{},key);
  await submit(key,input('third'),429);
  assert.equal((await submit(key,body,200)).id,first.id);
  assert.deepEqual(await limits(),{today:2,active:0,dailyLimit:2,maxActive:1});
  advance(day/2);
  await beat();
  assert.equal((await limits()).today,0);
  await submit(key,input('third'));
  assert.equal((await limits()).today,1);
});

test('ready equipment does not imply quota, and UTC midnight keeps a pending request active across capabilities',async t=>{
  const {issue,submit,call,beat,advance,decide}=await fixture(t);
  const key=await issue('sales',{maxActive:1,dailyLimit:1}),other=await issue('other');
  const reset=Date.UTC(2026,0,2);
  advance(day/2-1);
  await beat();
  const before=await call(catalog,undefined,key);
  assert.deepEqual(before.quota,{checkedAt:reset-1,dailyResetAt:reset,dailyRemaining:1,activeRemaining:1,blockers:[]});
  const first=input('one','guarded'),pending=await submit(key,first);
  const full=await call(catalog,undefined,key);
  assert.equal(full.capabilities[0].availability,'ready');
  assert.deepEqual(full.quota,{checkedAt:reset-1,dailyResetAt:reset,dailyRemaining:0,activeRemaining:0,blockers:['daily','active']});
  assert.deepEqual((await call('state')).apps.find(a=>a.id==='sales').quota,full.quota);
  assert.deepEqual((await call(catalog,undefined,other)).quota.blockers,[]);
  await submit(key,input('two'),429);
  assert.equal((await submit(key,first,200)).id,pending.id);
  assert.equal((await call('v1/receipts',{requestIds:['one']},key)).items[0].id,pending.id);
  advance(1);
  const after=await call(catalog,undefined,key);
  assert.deepEqual(after.quota,{checkedAt:reset,dailyResetAt:reset+day,dailyRemaining:1,activeRemaining:0,blockers:['active']});
  await submit(key,input('two'),429);
  await decide(pending,'reject');
  assert.deepEqual((await call(catalog,undefined,key)).quota.blockers,[]);
  const fresh=await submit(key,input('two'));
  await call(item(fresh)+'/cancel',{},key);
  assert.deepEqual((await call(catalog,undefined,key)).quota.blockers,['daily']);
});

test('rotation preserves job identity and usage while revocation cancels only waiting jobs',async t=>{
  const {issue,submit,call,claim,finish,read}=await fixture(t);
  const old=await issue(),other=await issue('other');
  const first=await submit(old,input('first'));
  const running=await claim();
  const second=await submit(old,input('second','guarded'));
  const third=await submit(old,input('third'));
  const unaffected=await submit(other,input('first'));
  const {token:key}=await call('apps/sales/rotate',{days:3});
  assert.notEqual(key,old);
  await read(old,first,401);
  assert.equal((await read(key,first)).status,'running');
  assert.equal((await submit(key,input('first'),200)).id,first.id);
  assert.equal((await call('apps/sales/revoke',{})).cancelled,2);
  await read(key,first,401);
  await call('apps/sales/rotate',{days:1},undefined,409);
  await finish(running);
  assert.equal((await read(other,unaffected)).status,'queued');
  const state=await call('state');
  const status=id=>state.jobs.find(j=>j.id===id).status;
  assert.equal(status(first.id),'succeeded');
  assert.equal(status(second.id),'cancelled');
  assert.equal(status(third.id),'cancelled');
  const stats=state.apps.find(a=>a.id==='sales').stats;
  assert.equal(stats.today,3);
  assert.equal(stats.active,0);
  assert.equal(stats.succeeded,1);
  assert.equal(stats.tokens,11);
  assert.equal(state.apps.find(a=>a.id==='other').stats.tokens,0);
});

test('only one administrator can rotate a reviewed generation, even with identical expiry times',async t=>{
  const {issue,submit,call,read,member,admin}=await fixture(t);
  const old=await issue('sales',{days:7}),manager=await member('admin');
  const pending=await submit(old,input('review','guarded'));
  const overview=async()=>(await call('state')).apps.find(a=>a.id==='sales');
  const versions=({tokenVersion,revision})=>({tokenVersion,revision});
  const before=await overview(),initial=versions(before);
  assert.deepEqual(initial,{tokenVersion:1,revision:0});
  const rotate='apps/sales/rotate',revoke='apps/sales/revoke';
  const responses=await Promise.all([admin,manager].map(actor=>call(rotate,{days:7,...initial},actor,[200,409])));
  assert.equal(responses.filter(result=>result.token).length,1);
  assert.match(responses.find(result=>result.error).error,/版本已变化.*刷新/);
  const {token,expiresAt}=responses.find(result=>result.token);
  assert.equal(expiresAt,before.expiresAt);
  await read(old,pending,401);
  const fresh=versions(await overview());
  assert.deepEqual(fresh,{tokenVersion:2,revision:0});
  const stale=async expected=>{
    for(const [path,body] of [[revoke,expected],[rotate,{days:30,...expected}]]){
      const denied=await call(path,body,admin,409);
      assert.match(denied.error,/版本已变化.*刷新/);
      assert.equal(denied.token,undefined);
    }
  };
  await stale(initial);
  assert.equal((await read(token,pending)).status,'pending');
  const grant={revision:0,dailyLimit:90,maxActive:5,capabilities:[brief,guarded]};
  const {confirmation}=await call('apps/sales/grants/preview',grant,manager);
  await call('apps/sales/grants/apply',{...grant,confirmation,confirm:true,confirmId:'sales',changeId:randomUUID()},manager);
  const changed=versions(await overview());
  assert.deepEqual(changed,{tokenVersion:2,revision:1});
  await call('v1/apps/sales/capabilities',undefined,token);
  const checked=(await overview()).catalogReadAt;
  assert.ok(checked>0);
  await stale(fresh);
  assert.equal((await read(token,pending)).status,'pending');
  assert.deepEqual(versions(await overview()),changed);
  assert.equal((await overview()).catalogReadAt,checked);
  assert.equal((await call(revoke,changed)).cancelled,1);
  await read(token,pending,401);
  await stale(changed);
  const audit=await call('audit');
  for(const path of [rotate,revoke])assert.equal(audit.filter(a=>a.action===path).length,1);
});

test('application version guards reject partial, unsafe and unknown fields and preserve legacy calls',async t=>{
  const {issue,call,admin,apps}=await fixture(t);
  const key=await issue();
  const current={tokenVersion:1,revision:0};
  for(const [action,fields] of [['rotate',{days:3}],['revoke',{}]]){
    const path='apps/sales/'+action;
    const invalid=[{tokenVersion:1},{revision:0},{tokenVersion:0,revision:0},{tokenVersion:null,revision:null},{...current,unexpected:true},
      ...[null,false,'1',-1,1.5,Number.MAX_SAFE_INTEGER+1].flatMap(v=>[{...current,tokenVersion:v},{...current,revision:v}])];
    for(const value of invalid)await call(path,{...fields,...value},admin,400);
    await call(path,{...fields,...current,tokenVersion:Number.MAX_SAFE_INTEGER},admin,409);
    await call(path,{...fields,...current,revision:Number.MAX_SAFE_INTEGER},admin,409);
  }
  await call('apps/sales/revoke',{days:3},admin,400);
  await call('apps/sales/rotate',current,admin,400);
  await call(catalog,undefined,key);
  const rotated=await call('apps/sales/rotate',{days:3});
  await call(catalog,undefined,rotated.token);
  assert.equal(apps.revoke('sales').cancelled,0);
  await call(catalog,undefined,rotated.token,401);
});

test('expiration cancels queued and pending jobs, stale approvals and old tokens cannot revive them',async t=>{
  const {issue,submit,call,advance,decide,read,admin}=await fixture(t);
  const key=await issue('sales',{days:1});
  const stale=await submit(key,input('stale','guarded'));
  const queued=await submit(key,input('queue'));
  advance(3600001);
  await decide(stale,'approve',admin,409);
  assert.equal((await read(key,stale)).status,'cancelled');
  assert.equal((await read(key,queued)).status,'queued');
  advance(day-3601001);
  const recent=await submit(key,input('recent','guarded'));
  const waiting=await submit(key,input('waiting'));
  advance(1001);
  await read(key,recent,401);
  await decide(recent,'approve',admin,409);
  const {token:fresh}=await call('apps/sales/rotate',{days:2});
  for(const job of [queued,recent,waiting])assert.equal((await read(fresh,job)).status,'cancelled');
  const next=await submit(fresh,input('new'));
  advance(day);
  assert.equal((await read(fresh,next)).status,'cancelled');
});

test('failure, ambiguous outcomes and existing requests never authorize a direct retry',async t=>{
  const {issue,call,read,submit,claim,finish,member,advance,admin}=await fixture(t);
  const key=await issue(),op=await member('operator');
  const failed=await submit(key,input('failed'));
  await finish(await claim(),false);
  const first=await read(key,failed);
  assert.equal(first.status,'failed');
  assert.doesNotMatch(JSON.stringify(first),/private execution error/);
  const lost=await submit(key,input('lost'));
  await claim();
  advance(50000);
  assert.equal((await read(key,lost)).status,'review');
  for(const job of [failed,lost]){
    for(const user of [admin,op])await call('jobs/'+job.id+'/retry',{},user,409);
    assert.equal((await submit(key,input(job.requestId),200)).id,job.id);
  }
  assert.equal((await call('state')).apps[0].stats.failed,1);
});

test('request meter is per application, including after token rotation',async t=>{
  const {issue,call,apps,advance}=await fixture(t);
  const key=await issue(),other=await issue('secondary');
  for(let i=0;i<599;i++)apps.authenticate('Bearer '+key,true);
  await call(catalog,undefined,key);
  await call(catalog,undefined,key,429);
  await call(catalog,undefined,other);
  const {token:fresh}=await call('apps/sales/rotate',{days:1});
  await call(catalog,undefined,fresh,429);
  advance(60000);
  await call(catalog,undefined,fresh);
});

test('closing reviewed jobs requires a current admin decision and keeps case details private',async t=>{
  const {issue,call,read,submit,claim,finish,member,advance,admin}=await fixture(t);
  const key=await issue(),op=await member('operator');
  const job=await submit(key,input('lost'));
  const attempt=await claim();
  const path='jobs/'+job.id;
  const resolve=path+'/resolve';
  const decision={note:'verified in internal case 792',expectedAttempt:1};
  await call(resolve,decision,admin,409);
  advance(50000);
  await call(resolve,decision,op,403);
  await call(resolve,{...decision,note:'a'},admin,400);
  await call(resolve,{...decision,expectedAttempt:2},admin,409);
  assert.equal((await call('state')).reviewJobs[0].id,job.id);
  assert.equal((await call(resolve,decision)).status,'cancelled');
  assert.equal((await call(path,undefined,op)).resolution.note,decision.note);
  await call(resolve,decision,admin,409);
  await assert.rejects(finish(attempt));
  assert.equal((await call('state')).reviewJobs.length,0);
  const external=await read(key,job);
  assert.equal(external.status,'cancelled');
  assert.match(external.reason,/勿重复/);
  assert.ok(!JSON.stringify(external).includes(decision.note));
  assert.ok((await call('audit')).some(a=>a.target===job.id&&a.action.endsWith('/resolve')));
});

test('application credentials cannot be supplied as task content or URL parameters',async t=>{
  const {issue,call,submit}=await fixture(t);
  const key=await issue();
  await submit(key,{...input('inline'),prompt:'test '+key},400);
  await call(catalog+'?token=invalid',undefined,key,400);
  assert.equal((await call(catalog,undefined,key)).limits.today,0);
  assert.ok(!JSON.stringify(await call('state')).includes(key));
});
