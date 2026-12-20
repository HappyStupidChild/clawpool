import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const start=Date.UTC(2026,0,1);
const task={agent:'main',prompt:'private job text'};
const report={name:'report',enabled:true,eligible:true};
const token=()=>randomBytes(32).toString('hex');
const ids=items=>items.map(j=>j.id);
const diagnostic=id=>'jobs/'+id+'/diagnostics';

async function setup(t){
  let now=start;
  const admin=token(),workers={a:token(),b:token(),c:token()};
  const {server,pool}=createPoolServer({file:':memory:',admin,workers,clock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,key=admin,status=200){
    const res=await fetch(url+path,{method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error||''));
    return data;
  }
  const member=async role=>(await api('users',{
    id:'sample-'+role,role,agents:['main'],department:'sales'
  },admin,201)).token;
  const app=async options=>(await api('apps',{id:'external',name:'Sample',capabilities:[{
    id:'brief',description:'Summary',agent:'main',nodes:['a'],...options
  }]},admin,201)).token;
  const op=await member('operator');
  const worker=(id,verb,args={})=>api('worker/'+verb,{id,instance:'test-'+id,...args},workers[id]);
  const beat=(id,{writer=[report],tags=['docs'],gateway=true,checkedAt=now,delivery}={})=>worker(id,'heartbeat',{
    agents:['main','writer'],tags,delivery,slots:8,cpu:3,memory:15,mock:false,running:[],
    machine:{fingerprint:id.repeat(64),gateway,managed:true,ready:true,checkedAt,hostname:'private-host',
      skills:[report],agents:[{id:'main',skills:[report]},{id:'writer',skills:writer}]}
  });
  const policy=(node,agent,limit,extra={})=>api('nodes/'+node+'/agents/'+agent,
    {paused:false,roles:['editor'],limit,...extra});
  const claim=async(node='a')=>(await worker(node,'claim')).job;
  const finish=(node,job,ok=true)=>worker(node,'finish',{jobId:job.id,lease:job.lease,ok,output:'private result'});
  const submit=async(extra={},key=admin)=>(await api('jobs',{...task,...extra},key,201)).id;
  return {pool,api,op,member,app,beat,policy,claim,finish,submit,advance:ms=>{now+=ms;}};
}

test('queue and diagnostics require staff even for the submitting employee or application',async t=>{
  const {api,member,op,app,submit,beat,advance}=await setup(t);
  await beat('a');
  await api('nodes/a/settings',{department:'sales'});
  const viewer=await member('viewer'),employee=await member('employee');
  const external=await app({approval:false});
  const own=await submit({},employee);
  const other=await api('v1/jobs',{capability:'brief',requestId:'id-1',prompt:task.prompt},external,201);
  advance(300001);await beat('a');
  for(const key of [undefined,op]){
    const page=await api('queue',undefined,key);
    assert.deepEqual(ids(page.jobs),[own,other.id]);
    assert.equal(page.jobs[1].appId,'external');
    assert.equal(page.jobs[1].capability,'brief');
    const detail=await api(diagnostic(own),undefined,key);
    assert.equal(detail.availability,'ready');
    assert.equal(page.jobs[0].waitReason,detail.reason);
    assert.doesNotMatch(JSON.stringify([detail,page]),/private job text|private-host|fingerprint|lease|requestKey/);
    assert.equal((await api('state',undefined,key)).attention.queue.total,2);
  }
  for(const key of [viewer,employee,external]){
    const status=key===external?401:403;
    for(const path of ['queue',diagnostic(own),diagnostic(other.id)])
      await api(path,undefined,key,status);
    const state=await api('state',undefined,key,key===external?401:200);
    assert.equal(state.attention,undefined);
    for(const node of state.nodes??[])assert.equal(node.desktopBusy,undefined);
  }
  await api(diagnostic('missing'),undefined,op,404);
  await api('jobs/'+own+'/cancel',{expectedAttempt:0},employee);
  await api(diagnostic(own),undefined,op,409);
});

test('strict 300-second threshold, tied timestamps and stable cursors across claims and cancellations',async t=>{
  const {api,pool,op,beat,advance,claim}=await setup(t);
  const original=Array.from({length:57},(_,i)=>pool.create({...task,priority:i===24?9:0}).id);
  advance(300000);
  assert.deepEqual((await api('queue')).jobs,[]);
  assert.deepEqual((await api('state')).attention.queue,{total:0,oldestAt:null,thresholdSeconds:300});
  advance(1);
  await beat('a');
  // Every waiting job is now outside the recent /state page.
  for(let i=0;i<205;i++)pool.create(task);
  const state=await api('state');
  assert.equal(state.jobs.length,200);
  assert.deepEqual(state.attention.queue,{total:57,oldestAt:start,thresholdSeconds:300});
  const page=after=>api('queue'+(after?'?after='+encodeURIComponent(after):''),undefined,op);
  const first=await page();
  assert.equal(first.now,start+300001);
  assert.equal(first.thresholdSeconds,300);
  assert.deepEqual(ids(first.jobs),original.slice(0,25));
  assert.match(first.nextAfter,/^\d+\.\d+$/);
  // Both cursor jobs change updatedAt while the client still has the previous page.
  assert.equal((await claim()).id,original[24]);
  const second=await page(first.nextAfter);
  assert.deepEqual(ids(second.jobs),original.slice(25,50));
  assert.ok(second.nextAfter);
  for(const i of [49,53])await api('jobs/'+original[i]+'/cancel',{expectedAttempt:0},op);
  const last=await page(second.nextAfter);
  assert.deepEqual(ids(last.jobs),original.slice(50).filter(id=>id!==original[53]));
  assert.equal(last.nextAfter,null);
  assert.equal((await api('state')).attention.queue.total,54);
  for(const q of ['after=','after=1.0','after=-1.2','after=1','after=1.2.3','after=1.9007199254740992',
    'after=9007199254740992.1','after=1.1&after=1.2','before=1.2','limit=10'])
    await api('queue?'+q,undefined,op,400);
});

test('attention separates operator approvals and snapshots from time spent in the current queue',async t=>{
  const {api,pool,op,beat,advance,app,submit,claim,finish}=await setup(t);
  await beat('a');
  pool.snapshotIntervalSeconds=60;
  const application=await app();
  const pending=await api('v1/jobs',{capability:'brief',requestId:'pilot',prompt:'demo'},application,201);
  const failed=await submit();
  await finish('a',await claim(),false);
  const operation=await api('commands',{nodes:['a'],kind:'backup'},op,201);
  advance(360000);
  const initial=(await api('state')).attention;
  assert.deepEqual(initial.operations,{total:1,oldestAt:start});
  assert.equal(initial.backup.enabled,true);
  assert.equal(initial.backup.overdue,true);
  assert.equal(initial.queue.total,0);
  await api('commands/'+operation.ids[0]+'/reject',{});
  await api('apps/external/jobs/'+pending.id+'/approve',{});
  await api('jobs/'+failed+'/retry',{expectedAttempt:1},op);
  pool.event('备份完成','test');
  const current=(await api('state',undefined,op)).attention;
  assert.deepEqual(current.operations,{total:0,oldestAt:null});
  assert.equal(current.backup.lastSuccess,start+360000);
  assert.equal(current.backup.overdue,false);
  assert.equal(current.queue.total,0);
  advance(300000);
  assert.deepEqual((await api('queue')).jobs,[]);
  advance(1);
  const page=await api('queue');
  assert.deepEqual(ids(page.jobs),[pending.id,failed]);
  assert.equal(page.jobs[1].attempts,1);
  assert.equal(page.jobs[1].updatedAt,start+360000);
  assert.equal((await api('state')).attention.queue.oldestAt,start+360000);
});

test('diagnostics respect department, app allowlist, role, tag, per-agent skill and actual readiness',async t=>{
  const {api,op,member,app,beat,policy,claim,finish,submit}=await setup(t);
  for(const id of ['a','b','c']){
    await beat(id);
    await api('nodes/'+id+'/settings',{department:id==='a'?'sales':'finance',name:'Mac '+id});
    await policy(id,'writer',2);
  }
  const employee=await member('employee');
  const personal=await submit({},employee);
  const scoped=await api(diagnostic(personal),undefined,op);
  assert.deepEqual(ids(scoped.options),['a']);
  assert.equal(scoped.options[0].candidate,'main');
  assert.equal(await claim('b'),null);
  const first=await claim('a');
  assert.equal(first.id,personal);
  await finish('a',first);

  const external=await app({approval:false,nodes:['b','c'],agent:'editor',byRole:true,tag:'docs',skill:'report'});
  await beat('b',{writer:[{...report,eligible:false}]});
  await beat('c',{tags:[]});
  const job=await api('v1/jobs',{capability:'brief',requestId:'id-2',prompt:'demo'},external,201);
  async function check(status){
    const report=await api(diagnostic(job.id),undefined,op);
    assert.equal(report.availability,status);
    assert.equal(report.byRole,true);
    assert.equal(report.agent,'editor');
    assert.deepEqual(ids(report.options).sort(),['b','c']);
    assert.equal((await api('jobs/'+job.id)).waitReason,report.reason);
    assert.equal((await api('v1/jobs/'+job.id,undefined,external)).reason,report.reason);
    assert.equal((await api('v1/capabilities',undefined,external)).capabilities[0].availability,status);
    return Object.fromEntries(report.options.map(n=>[n.id,n]));
  }
  const blocked=await check('unavailable');
  assert.match(blocked.b.reason,/技能/);
  assert.match(blocked.c.reason,/标签/);
  assert.equal(blocked.b.candidate,null);
  for(const id of ['a','b','c'])assert.equal(await claim(id),null);
  await beat('c',{gateway:false});
  assert.match((await check('unavailable')).c.reason,/Gateway/);
  await beat('c',{checkedAt:start-90000});
  assert.equal((await check('unavailable')).c.candidate,null);
  assert.equal(await claim('c'),null);
  await beat('c');
  await policy('c','writer',2,{roles:[]});
  assert.match((await check('unavailable')).c.reason,/角色/);
  await policy('c','writer',2);
  await api('nodes/c/settings',{department:'finance',allowedAgents:['main']});
  assert.equal((await check('unavailable')).c.candidate,null);
  assert.equal(await claim('c'),null);
  await api('nodes/c/settings',{department:'finance'});
  const ready=await check('ready');
  assert.equal(ready.c.candidate,'writer');
  assert.equal(ready.b.candidate,null);
  assert.equal((await api(diagnostic(job.id))).options[0].id,'c');
  assert.equal(await claim('a'),null);
  const actual=await claim('c');
  assert.equal(actual.id,job.id);
  assert.equal(actual.agent,ready.c.candidate);
  await api(diagnostic(job.id),undefined,op,409);
});

test('freeSlots counts eligible agent capacity while desktop locks only block another desktop job',async t=>{
  const {api,op,beat,policy,submit,claim,finish}=await setup(t);
  await beat('a');
  await beat('b');
  await policy('a','writer',2);
  await policy('a','main',1);
  async function state(free,desktop){
    const node=(await api('state',undefined,op)).nodes.find(n=>n.id==='a');
    assert.equal(node.freeSlots,free);
    assert.equal(node.desktopBusy,desktop);
  }
  const options=async id=>{
    const result=await api(diagnostic(id),undefined,op);
    assert.deepEqual(ids(result.options),['a']);
    assert.equal(result.availability,result.options[0].availability);
    assert.equal(result.reason,(await api('jobs/'+id)).waitReason);
    return result.options[0];
  };
  await state(3,false);
  const held=await submit({pin:'a',desktop:true});
  const first=await claim();
  assert.equal(first.id,held);
  await state(2,true);
  const main=await submit({pin:'a'});
  const pending=await submit({pin:'a',desktop:true,agent:'writer'});
  const regular=await submit({pin:'a',agent:'writer'});
  const capped=await options(main),locked=await options(pending);
  assert.equal(capped.availability,'busy');
  assert.match(capped.reason,/并发/);
  assert.equal(locked.availability,'busy');
  assert.match(locked.reason,/桌面/);
  assert.equal(locked.candidate,null);
  assert.equal((await options(regular)).candidate,'writer');
  assert.equal(await claim('b'),null);
  const second=await claim();
  assert.equal(second.id,regular);
  assert.equal(await claim(),null);
  await state(1,true);
  await api('jobs/'+main+'/cancel',{});
  await finish('a',first);
  await state(2,false);
  assert.equal((await options(pending)).candidate,'writer');
  const next=await claim();
  assert.equal(next.id,pending);
  await state(1,true);
  await policy('a','main',1,{paused:true});
  await state(0,true);
  await finish('a',second);
  await finish('a',next);
  await state(2,false);
  await api('nodes/a/capacity',{limit:1},op);
  await state(1,false);
  await api('nodes/a/pause',{},op);
  await state(0,false);
  await api('nodes/a/resume',{},op);
  await state(1,false);
});

test('retry and cancel compare expectedAttempt against the current run, with legacy empty bodies supported',async t=>{
  const {api,op,beat,claim,finish,submit}=await setup(t);
  await beat('a');
  const id=await submit({maxAttempts:2});
  const change=(verb,expectedAttempt,status=200)=>api('jobs/'+id+'/'+verb,{expectedAttempt},op,status);
  for(const invalid of [-1,0.5,'0',null,false,Number.MAX_SAFE_INTEGER+1]){
    await change('cancel',invalid,400);
    await change('retry',invalid,400);
  }
  await change('cancel',1,409);
  await finish('a',await claim(),false);
  await change('cancel',0,409);
  assert.equal((await api('jobs/'+id)).status,'queued');
  await finish('a',await claim(),false);
  await change('retry',1,409);
  assert.equal((await api('jobs/'+id)).status,'failed');
  await change('retry',2);
  await change('retry',2,409);
  await finish('a',await claim(),false);
  await change('retry',2,409);
  await api('jobs/'+id+'/retry',{},op);
  await change('cancel',2,409);
  await change('cancel',3);
  assert.equal((await api('jobs/'+id)).status,'cancelled');
  const legacy=await submit();
  await api('jobs/'+legacy+'/cancel',{},op);
  assert.equal((await api('jobs/'+legacy)).status,'cancelled');
});

test('diagnostics agree with the claim guard for a revoked retry left queued by an older controller',async t=>{
  const {pool,api,op,beat,advance,submit,claim,finish}=await setup(t);
  await beat('a');
  const id=await submit({},op);
  await finish('a',await claim(),false);
  await api('users/sample-operator/revoke',{});
  const blocked=(await api('jobs/'+id)).retryBlocked;
  assert.match(blocked,/停用/);
  // Simulate the prior controller's persisted state. The public retry API now rejects it.
  pool.sql("UPDATE jobs SET status='queued' WHERE id=?").run(id);
  advance(300001);
  await beat('a');
  const detail=await api(diagnostic(id));
  assert.equal(detail.availability,'unavailable');
  assert.equal(detail.reason,blocked);
  assert.deepEqual(detail.options,[]);
  assert.equal((await api('queue')).jobs[0].waitReason,blocked);
  assert.equal((await api('state')).jobs[0].waitReason,blocked);
  assert.equal((await api('jobs/'+id)).waitReason,blocked);
  assert.equal(await claim('a'),null);
  assert.equal((await api('jobs/'+id)).status,'review');
});

test('staff distinguish a registered Mac awaiting its first heartbeat from an unknown pin and a stale Worker',async t=>{
  const {api,op,submit,beat,advance,member}=await setup(t);
  const first=await submit({pin:'a'}),missing=await submit({pin:'unregistered'});
  const any=await submit();
  advance(300001);
  const queue=(await api('queue',undefined,op)).jobs;
  for(const [id,cause,reason] of [[first,'offline','已登记，等待首次心跳'],[missing,'scope','设备未登记']]){
    const detail=await api('queue/'+id+'/inspection',undefined,op);
    const report=await api(diagnostic(id),undefined,op);
    assert.equal(detail.cause,cause);
    assert.equal(report.reason,reason);
    assert.equal(report.reason,detail.reason);
    assert.equal(report.availability,'unavailable');
    assert.deepEqual(ids(report.options),ids(detail.options));
    assert.deepEqual(report.options[0],{id:report.pin,name:'',active:0,slots:0,candidate:null,availability:'unavailable',reason});
    assert.equal(queue.find(j=>j.id===id).waitReason,reason);
    assert.equal((await api('jobs/'+id,undefined,op)).waitReason,reason);
    assert.equal((await api('state',undefined,op)).jobs.find(j=>j.id===id).waitReason,reason);
  }
  assert.deepEqual(ids((await api(diagnostic(any))).options),['a','b','c']);
  await beat('a');
  assert.equal((await api(diagnostic(first))).options[0].candidate,'main');
  await api('nodes/a/settings',{department:'sales'});
  const employee=await member('employee');
  const restricted=await submit({},employee);
  assert.deepEqual(ids((await api(diagnostic(restricted))).options),['a']);
  assert.equal((await api('jobs/'+restricted,undefined,employee)).waitReason,undefined);
  advance(21000);
  assert.match((await api(diagnostic(first))).reason,/离线/);
  assert.equal((await api(diagnostic(any))).options.find(n=>n.id==='b').reason,'已登记，等待首次心跳');
});

test('desktop ownership takes priority over full device or agent slots only for matching skilled hosts',async t=>{
  const {api,op,beat,policy,claim,finish,submit}=await setup(t);
  await beat('a');
  await policy('a','writer',1);
  await api('nodes/a/capacity',{limit:1},op);
  await submit({pin:'a',agent:'writer',desktop:true});
  const held=await claim();
  const waiting=[];
  for(const agent of ['writer','main']){
    const id=await submit({pin:'a',agent,desktop:true});
    waiting.push(id);
    const report=await api(diagnostic(id),undefined,op);
    const detail=await api('queue/'+id+'/inspection',undefined,op);
    assert.equal(detail.cause,'desktop');
    assert.equal(report.availability,'busy');
    assert.equal(report.reason,detail.reason);
    assert.equal(report.options[0].reason,detail.reason);
    assert.equal(report.options[0].candidate,null);
    assert.equal((await api('jobs/'+id,undefined,op)).waitReason,detail.reason);
    assert.equal((await api('queue/analysis',{q:id},op)).items[0].reason,detail.reason);
  }
  assert.match((await api(diagnostic(await submit({pin:'a'})))).reason,/并发/);
  assert.equal(await claim(),null);
  await finish('a',held);
  for(const id of waiting)assert.equal((await api(diagnostic(id))).availability,'ready');
});

test('a desktop lock on a Mac without the required skill cannot mask capacity on a qualified Mac',async t=>{
  const {api,op,beat,claim,finish,submit}=await setup(t);
  await beat('a');
  await beat('b',{writer:[]});
  await api('nodes/a/capacity',{limit:1},op);
  await submit({pin:'a'});
  const held=await claim('a');
  const lock=await submit({pin:'b',desktop:true});
  assert.equal((await claim('b')).id,lock);
  const id=await submit({agent:'writer',desktop:true,skill:'report'});
  const diagnosis=await api(diagnostic(id),undefined,op);
  assert.match(diagnosis.reason,/并发/);
  assert.match(diagnosis.options.find(n=>n.id==='b').reason,/技能/);
  assert.equal((await api('queue/'+id+'/inspection')).cause,'capacity');
  await finish('a',held);
  assert.equal((await claim('a')).id,id);
});

test('a restored Mac must heartbeat before staff see its roster and external callers receive no registration detail',async t=>{
  const {api,pool,op,beat,app}=await setup(t);
  await beat('a');
  await api('nodes/a/settings',{name:'private-legacy-mac'});
  const token=await app({approval:false});
  const {id}=await api('v1/jobs',{capability:'brief',requestId:'restore',prompt:task.prompt},token,201);
  pool.db.exec(`UPDATE nodes SET lastSeen=0,paused=1;
    UPDATE inventory SET fingerprint=NULL,instance=NULL,machine=NULL,remoteId=NULL;`);
  const detail=await api(diagnostic(id),undefined,op);
  assert.equal(detail.reason,'已登记，等待首次心跳');
  assert.equal(detail.reason,(await api('queue/'+id+'/inspection',undefined,op)).reason);
  assert.deepEqual(detail.options,[{id:'a',name:'',active:0,slots:0,candidate:null,availability:'unavailable',reason:detail.reason}]);
  const receipt=await api('v1/jobs/'+id,undefined,token);
  assert.match(receipt.reason,/离线/);
  assert.doesNotMatch(JSON.stringify(receipt),/登记|首次心跳|private-|options|candidate|fingerprint/);
});

test('a registered Mac awaiting its first heartbeat cannot hide delivery trouble on an eligible Worker',async t=>{
  const {api,op,beat,submit}=await setup(t);
  await beat('a',{delivery:{pending:1,expired:0,oldestAt:start,fault:false,blocked:true}});
  const id=await submit();
  const detail=await api(diagnostic(id),undefined,op);
  assert.match(detail.reason,/正在补传/);
  assert.equal((await api('jobs/'+id,undefined,op)).waitReason,detail.reason);
  assert.equal((await api('queue/'+id+'/inspection',undefined,op)).cause,'delivery');
  await beat('b');
  assert.equal((await api(diagnostic(id),undefined,op)).availability,'ready');
});
