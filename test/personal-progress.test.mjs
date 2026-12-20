// In-memory controller and synthetic reports over authenticated loopback HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const secret=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,0,4,8,59),minute=60_000;
const path='jobs/progress';
const counts={all:0,attention:0,queued:0,running:0,succeeded:0,failed:0,review:0,cancelled:0};
const direct={agent:'Writer',prompt:'unique-instruction'},role={...direct,byRole:true};
const schedule={...role,name:'My daily task',time:'09:00',zone:'UTC',days:[1],limit:2};
const internal=/private-|fingerprint|requestKey|lease|assignedAgent|department|hostname|workerVersion|retryBlocked|credential|model|agentLimit|tokens|usage|resolutionNote/;
const ids=page=>page.items.map(r=>r.id);
const a='private-a',b='private-b';
const result='finished document';

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=secret(),workers={[a]:secret(),[b]:secret()};
  const {server,pool,schedules}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,key=admin,status=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(key)headers.Authorization='Bearer '+key;
    if(requestId!==undefined)headers['Idempotency-Key']=requestId;
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,status,route+' '+(data.error??''));
    return data;
  }
  const member=async(id,role='employee',department='sales')=>(await api('users',{
    id,role,department,agents:['Writer','Missing'],...(role==='employee'?{roles:['Writer']}:{})
  },admin,201)).token;
  const alice=await member('Lin');
  const list=(body={},key=alice,status)=>api(path,body,key,status);
  const detail=(id,key=alice,status)=>api('jobs/'+id,undefined,key,status);
  const submit=async(input=direct,key=alice,requestId)=>(await api('jobs',input,key,201,requestId)).id;
  const node=(id,action,body={})=>api('nodes/'+id+'/'+action,body);
  const policy=(id,patch={})=>node(id,'agents/private-holder',{roles:['Writer'],limit:1,paused:false,...patch});
  const send=(id,action,patch={})=>api('worker/'+action,{id,instance:'private-runtime-'+id,...patch},workers[id]);
  const beat=(id=a,changes={})=>send(id,'heartbeat',{
    mock:false,agents:['Writer','private-holder'],tags:['private-tag'],slots:3,cpu:10,memory:20,running:[],
    machine:{hostname:'private-host',fingerprint:(id===a?'a':'b').repeat(64),error:'private-log',
      ready:true,managed:true,gateway:true,checkedAt:now,agents:[{id:'Writer'},{id:'private-holder'}],
      model:'vendor/private-model',skills:[],...changes}
  });
  const join=async(id=a,department='sales')=>{
    await beat(id);
    await node(id,'settings',{name:'private-label',department,group:'private-group'});
    await policy(id);
  };
  const claim=async(id=a)=>(await send(id,'claim')).job;
  const finish=(job,outcome={ok:true},id=a)=>send(id,'finish',{jobId:job.id,lease:job.lease,...outcome,
    output:outcome.output??(outcome.ok?result:'private-failure'),usage:{total:1234}});
  const scope=async(agents,roles,revision=1)=>{
    const body={agents,roles,revision};
    const {confirmation}=await api('users/Lin/scope/preview',body);
    return api('users/Lin/scope',{...body,confirmation});
  };
  const plan=async(key=alice)=>{
    const {slots}=await api('schedules/preview',schedule,key);
    return api('schedules',{...schedule,confirm:true,expectedNextAt:slots[0]},key,201,'private-schedule');
  };
  return {admin,alice,workers,pool,schedules,api,member,list,detail,submit,node,policy,beat,join,claim,finish,scope,plan,
    advance:ms=>{now+=ms;}};
}

async function readOnly(pool,fn){
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{await fn();assert.equal(changes(),before);}
  finally{pool.db.exec('PRAGMA query_only=OFF');}
}

function progress(row,code,{attention=false,needsReview=false,source='manual',waitingUntil=null,
  startedAt=null,endedAt=null,resolvedAt=null,now=start}={}){
  const {action,reason}=row;
  assert.ok(typeof reason==='string'&&reason.length>0);
  assert.equal(typeof action,'string');
  assert.deepEqual(row,{code,attention,needsReview,source,waitingUntil,startedAt,endedAt,resolvedAt,now,action,reason});
  assert.doesNotMatch(JSON.stringify(row),internal);
}

test('only employees see their progress and never inherit another owner’s tasks, even with the same department, target and request ID',async t=>{
  const {api,admin,workers,alice,pool,member,list,detail,submit,join}=await fixture(t);
  assert.deepEqual(await list(),{now:start,page:1,pageSize:20,total:0,counts,items:[]});
  await join();
  const near=await member('Lin-2'),other=await member('Tao','employee','design');
  const operator=await member('private-operator','operator'),viewer=await member('private-viewer','viewer');
  const {token:app}=await api('apps',{id:'External',name:'private-company',capabilities:[
    {id:'draft',description:'private-description',agent:'Writer',nodes:[a],approval:false}
  ]},admin,201);
  const requestId='private-reference';
  const owned=await submit(role,alice,requestId);
  const same=await submit(role,near,requestId),foreign=await submit(role,other,requestId);
  const manual=await submit(role,admin,requestId);
  const external=await api('v1/jobs',{requestId,prompt:'private-job',capability:'draft'},app,201);
  for(const key of [admin,operator,viewer,workers[a],app,null]){
    const denied=await list({},key,[admin,operator,viewer].includes(key)?403:401);
    assert.ok(!JSON.stringify(denied).includes(owned));
  }
  for(const id of [same,foreign,manual,external.id,'unknown']){
    await detail(id,alice,404);
    assert.equal((await list({q:id})).total,0);
  }
  await api('jobs/'+same+'/cancel',{},alice,403);
  await api('jobs/'+owned+'/attempts',undefined,alice,403);
  await api('jobs/'+owned+'/diagnostics',undefined,alice,403);
  await readOnly(pool,async()=>{
    const page=await list();
    assert.deepEqual(ids(page),[owned]);
    assert.deepEqual(page.counts,{...counts,all:1,queued:1});
    assert.deepEqual(ids(await list({},near)),[same]);
    assert.deepEqual(ids(await list({},other)),[foreign]);
    const item=page.items[0];
    assert.deepEqual(item,{id:owned,agent:'Writer',byRole:true,status:'queued',attempts:0,createdAt:start,updatedAt:start,progress:item.progress});
    progress(item.progress,'ready');
    const mine=await detail(owned);
    assert.equal(mine.prompt,direct.prompt);
    assert.equal(mine.output,'');
    assert.deepEqual(mine.progress,{...item.progress,runs:[],totalRuns:0});
    assert.doesNotMatch(JSON.stringify([mine,page]),internal);
    assert.ok(!JSON.stringify(page).includes(direct.prompt));
    assert.equal((await detail(owned,admin)).progress,undefined);
    assert.equal((await detail(owned,operator)).progress,undefined);
  });
  for(const response of [await api('state',undefined,alice),await api('jobs',undefined,alice)]){
    assert.deepEqual(response.jobs.map(j=>j.id),[owned]);
    assert.ok(!Object.hasOwn(response.jobs[0],'progress'));
  }
});

test('partial deliveries need attention across pages without changing execution status, sharing content or triggering review',async t=>{
  const {pool,join,submit,claim,finish,member,list,detail,plan,advance,schedules,beat}=await fixture(t);
  await join();
  const peer=await member('Lin2');
  const complete=async(id,output)=>{
    const job=await claim();
    assert.equal(job.id,id);
    await finish(job,{ok:true,output});
  };
  const foreign=await submit(direct,peer);
  await complete(foreign,'');
  const examples=[
    ['empty',' \t\n',/未收到文字/,/执行记录/],
    ['truncated','private-data\n[结果过长，已截断]',/截断/,/完整原文/],
    ['invalid','private-data\0尾',/无效字符/,/原文/],
    ['omitted','private-data\n[仅返回文本，附件未传输]',/附件未传输/,/原始附件/]
  ];
  const expected=[];
  for(let i=0;i<21;i++){
    const [warning,output,reason,action]=examples[i%examples.length];
    const id=await submit();
    await complete(id,output);
    expected.unshift({id,warning,reason,action});
  }
  const good=await submit();
  await complete(good,result);
  await plan();advance(minute);schedules.tick();await beat();
  const scheduled=await claim();
  await finish(scheduled,{ok:true,output:''});
  await readOnly(pool,async()=>{
    const filter={source:'manual',filter:'attention'};
    const first=await list(filter),second=await list({...filter,page:2});
    assert.deepEqual(first.counts,{...counts,all:22,succeeded:22,attention:21});
    assert.equal(second.total,21);
    assert.deepEqual([...ids(first),...ids(second)],expected.map(r=>r.id));
    assert.doesNotMatch(JSON.stringify([first,second]),internal);
    for(const [i,j] of [...first.items,...second.items].entries()){
      assert.equal(j.status,'succeeded');
      assert.equal(j.outputWarning,expected[i].warning);
      assert.ok(!('output' in j)&&!('prompt' in j));
      progress(j.progress,'succeeded',{attention:true,startedAt:start,endedAt:start,now:start+minute});
      assert.match(j.progress.reason,expected[i].reason);
      assert.match(j.progress.action,expected[i].action);
      const full=await detail(j.id);
      assert.equal(full.outputWarning,j.outputWarning);
      assert.deepEqual(full.progress,{...j.progress,runs:full.progress.runs,totalRuns:1});
    }
    const normal=(await list({q:good,filter:'succeeded'})).items[0];
    assert.ok(!('outputWarning' in normal)&&!normal.progress.attention);
    assert.equal((await list({filter:'review'})).total,0);
    assert.deepEqual(ids(await list({filter:'attention',source:'schedule',target:'role'})),[scheduled.id]);
    assert.deepEqual(ids(await list({filter:'attention'},peer)),[foreign]);
    assert.equal((await list({q:foreign})).total,0);
    await detail(foreign,undefined,404);
  });
});

test('identical names for direct agents and roles respect department and active limits; queued attention starts strictly after five minutes',async t=>{
  const {api,alice,join,beat,node,submit,claim,finish,list,detail,policy,advance}=await fixture(t);
  await join(a,'');
  await join(b,'design');
  const directId=await submit();
  const roleId=await submit(role);
  assert.deepEqual(ids(await list({target:'agent'})),[directId]);
  assert.deepEqual(ids(await list({target:'role'})),[roleId]);
  assert.deepEqual((await list()).counts,{...counts,all:2,queued:2,attention:2});
  for(const item of (await list()).items)progress(item.progress,'unavailable',{attention:true});
  assert.equal(await claim(a),null);
  assert.equal(await claim(b),null);
  await node(a,'settings',{department:'sales',allowedAgents:['Writer']});
  assert.deepEqual(ids(await list({filter:'attention'})),[roleId]);
  const work=await claim(a);
  assert.equal(work.id,directId);
  assert.equal(work.agent,'Writer');
  await finish(work);
  await node(a,'settings',{department:'sales'});
  const active=await claim(a);
  assert.equal(active.id,roleId);
  assert.equal(active.agent,'private-holder');
  const queued=await submit(role);
  progress((await list({q:queued})).items[0].progress,'busy');
  assert.equal((await list({filter:'attention'})).total,0);
  assert.equal(await claim(b),null);
  await finish(active);
  await policy(a,{paused:true});
  assert.deepEqual(ids(await list({filter:'attention'})),[queued]);
  await policy(a);
  advance(300000);
  await beat();
  assert.equal((await list({filter:'attention'})).total,0);
  advance(1);
  const page=await list({filter:'attention'});
  assert.deepEqual(ids(page),[queued]);
  assert.deepEqual(page.counts,{...counts,all:3,queued:1,succeeded:2,attention:1});
  progress(page.items[0].progress,'ready',{attention:true,now:start+300001});
  assert.equal((await detail(queued)).progress.attention,true);
  await api('jobs/'+queued+'/cancel',{expectedAttempt:0},alice);
  assert.equal((await list({filter:'attention'})).total,0);
  assert.equal((await detail(queued)).progress.code,'cancelled');
});

test('uncertain work and manual closure keep the original attempt clock and flag follow-up without disclosing the operator resolution',async t=>{
  const {api,admin,alice,pool,join,submit,claim,finish,list,detail,advance}=await fixture(t);
  await join();
  const id=await submit(role);
  advance(10);
  const active=await claim();
  assert.equal(active.id,id);
  const running=await detail(id);
  const trace={attempt:1,startedAt:start+10,endedAt:null,outcome:'running',requeued:false};
  assert.deepEqual(running.progress.runs,[trace]);
  progress((await list()).items[0].progress,'running',{now:start+10,startedAt:start+10});
  assert.doesNotMatch(JSON.stringify(running),internal);
  assert.ok(!JSON.stringify(running).includes(active.lease));
  advance(10);
  await finish(active,{uncertain:true});
  const evidence={attention:true,needsReview:true,startedAt:start+10,endedAt:start+20,now:start+20};
  progress((await list()).items[0].progress,'review',evidence);
  const uncertain=await detail(id);
  assert.equal(uncertain.output,'');
  assert.equal(uncertain.progress.totalRuns,1);
  assert.deepEqual(uncertain.progress.runs,[{...trace,endedAt:start+20,outcome:'uncertain'}]);
  assert.doesNotMatch(JSON.stringify(uncertain),internal);
  assert.equal((await detail(id,admin)).output,'private-failure');
  const resolve={expectedAttempt:1,note:'private-resolution-note'};
  await api('jobs/'+id+'/resolve',resolve,alice,403);
  advance(10);
  await api('jobs/'+id+'/resolve',resolve);
  await readOnly(pool,async()=>{
    const closed=await detail(id);
    assert.equal(closed.status,'cancelled');
    assert.equal(closed.output,'');
    assert.deepEqual(closed.progress.runs,uncertain.progress.runs);
    assert.doesNotMatch(JSON.stringify(closed),internal);
    const page=await list({filter:'attention'});
    assert.deepEqual(page.counts,{...counts,all:1,attention:1,cancelled:1});
    assert.deepEqual(ids(page),[id]);
    progress(page.items[0].progress,'resolved',{...evidence,resolvedAt:start+30,now:start+30});
    assert.equal((await list({filter:'review'})).total,0);
  });
});

test('retries keep the latest ten actual attempts, clear previous failure text and expose only a successful deliverable',async t=>{
  const {api,alice,member,join,submit,claim,finish,list,detail,advance}=await fixture(t);
  const operator=await member('private-ops','operator');
  await join();
  const id=await submit(role);
  const traces=[];
  for(let attempt=1;attempt<=12;attempt++){
    const startedAt=start+attempt*10;
    advance(attempt===1?10:5);
    const lease=await claim();
    assert.equal(lease.id,id);
    advance(5);
    const ok=attempt===12;
    await finish(lease,{ok});
    const endedAt=startedAt+5;
    traces.unshift({attempt,startedAt,endedAt,outcome:ok?'succeeded':'failed',requeued:false});
    const current=await detail(id);
    assert.equal(current.attempts,attempt);
    assert.equal(current.output,ok?result:'');
    assert.equal(current.progress.totalRuns,attempt);
    assert.deepEqual(current.progress.runs,traces.slice(0,10));
    assert.doesNotMatch(JSON.stringify(current),internal);
    const page=await list();
    assert.doesNotMatch(JSON.stringify(page),internal);
    assert.doesNotMatch(JSON.stringify(page),/finished document|unique-instruction|totalRuns|"runs"/);
    progress(page.items[0].progress,ok?'succeeded':'failed',{now:endedAt,startedAt,endedAt,attention:!ok});
    if(ok)break;
    const retry='jobs/'+id+'/retry';
    if(attempt===1)await api(retry,{expectedAttempt:attempt},alice,403);
    await api(retry,{expectedAttempt:attempt},operator);
    const next=await detail(id);
    assert.equal(next.output,'');
    assert.equal(next.progress.code,'ready');
    assert.equal(next.progress.startedAt,startedAt);
    assert.equal(next.progress.endedAt,endedAt);
    assert.equal(next.progress.attention,false);
    assert.deepEqual(next.progress.runs,traces.slice(0,10));
  }
  assert.deepEqual((await list()).counts,{...counts,all:1,succeeded:1});
  assert.deepEqual((await detail(id)).progress.runs.map(r=>r.attempt),[12,11,10,9,8,7,6,5,4,3]);
});

test('missing legacy evidence never borrows an earlier start time; stale leases remain running until controller cleanup',async t=>{
  const {api,admin,pool,join,submit,claim,finish,advance,detail,list}=await fixture(t);
  await join();
  const id=await submit();
  await finish(await claim(),{ok:false});
  await api('jobs/'+id+'/retry',{expectedAttempt:1});
  advance(10);
  const lease=await claim();
  assert.equal(lease.id,id);
  pool.sql('DELETE FROM job_attempts WHERE jobId=? AND attempt=2').run(id);
  advance(45_000);
  await readOnly(pool,async()=>{
    const running=await detail(id);
    assert.equal(running.status,'running');
    assert.equal(running.progress.totalRuns,1);
    assert.equal(running.progress.startedAt,null);
    assert.equal(running.progress.endedAt,null);
    assert.deepEqual(running.progress.runs,[{attempt:1,startedAt:start,endedAt:start,outcome:'failed',requeued:false}]);
    progress((await list()).items[0].progress,'running',{now:start+45010});
  });
  pool.expire();
  const lost=await detail(id);
  assert.equal(lost.output,'');
  assert.equal(lost.progress.code,'review');
  assert.equal(lost.progress.needsReview,true);
  assert.equal(lost.progress.startedAt,null);
  assert.equal(lost.progress.endedAt,null);
  assert.equal(lost.progress.totalRuns,1);
  assert.doesNotMatch(JSON.stringify(lost),internal);
  assert.equal((await detail(id,admin)).status,'review');
});

test('scheduled tasks keep owner and source boundaries; exact wait expiry is visible without mutating the queue',async t=>{
  const {alice,api,pool,schedules,member,join,beat,plan,submit,list,detail,advance}=await fixture(t);
  const peer=await member('Lin2');
  await join();
  const manual=await submit(role,alice,'private-schedule');
  const first=await plan(),second=await plan(peer);
  advance(minute);
  schedules.tick();
  await beat();
  const scheduled=async(target,key)=>(await api('schedules/'+target.id,undefined,key)).runs[0].jobId;
  const id=await scheduled(first,alice),other=await scheduled(second,peer);
  assert.notEqual(id,other);
  await detail(other,alice,404);
  assert.deepEqual(ids(await list({source:'schedule'},peer)),[other]);
  assert.deepEqual(ids(await list({source:'manual'})),[manual]);
  const active=await list({source:'schedule',target:'role',q:'writer'});
  assert.deepEqual(ids(active),[id]);
  assert.deepEqual(active.counts,{...counts,all:1,queued:1});
  const waitingUntil=start+31*minute;
  progress(active.items[0].progress,'ready',{source:'schedule',now:start+minute,waitingUntil});
  const scheduledDetail=await detail(id);
  assert.equal(scheduledDetail.scheduleId,first.id);
  assert.equal(scheduledDetail.scheduleDueAt,start+minute);
  assert.equal(scheduledDetail.progress.waitingUntil,waitingUntil);
  advance(30*minute-1);
  await beat();
  assert.equal((await detail(id)).progress.code,'ready');
  advance(1);
  await readOnly(pool,async()=>{
    const expired=await list({source:'schedule',filter:'attention'});
    assert.deepEqual(ids(expired),[id]);
    progress(expired.items[0].progress,'expired',{source:'schedule',waitingUntil,attention:true,now:waitingUntil});
    assert.equal((await detail(id)).progress.code,'expired');
    assert.equal(pool.get(id).status,'queued');
    assert.equal(pool.get(other).status,'queued');
  });
  await beat();
  const closed=await detail(id);
  assert.equal(closed.status,'cancelled');
  assert.equal(closed.output,'');
  assert.equal(closed.progress.code,'cancelled');
  assert.equal(closed.progress.waitingUntil,null);
  assert.equal(closed.progress.needsReview,false);
  assert.equal((await list({source:'schedule',filter:'attention'})).total,0);
  assert.equal((await detail(manual)).progress.code,'ready');
});

test('removing a role withdraws only that route; a previously saved stale queue cannot inherit its identically named direct grant',async t=>{
  const {api,admin,alice,pool,join,scope,submit,claim,finish,detail,list}=await fixture(t);
  await join();
  const active=await submit(role);
  const lease=await claim();
  const queued=await submit(role);
  const kept=await submit();
  const change=await scope(['Writer'],[]);
  assert.deepEqual(change.impact,{running:1,queued:1,schedules:0});
  assert.equal((await detail(active)).progress.code,'running');
  const withdrawn=await detail(queued);
  assert.equal(withdrawn.output,'');
  assert.equal(withdrawn.progress.code,'cancelled');
  assert.equal(withdrawn.progress.needsReview,false);
  assert.equal((await detail(kept)).progress.code,'ready');
  await api('jobs',role,alice,403);
  await finish(lease,{ok:false});
  const failed=await detail(active);
  assert.equal(failed.status,'failed');
  assert.equal(failed.progress.attention,true);
  assert.equal(failed.output,'');
  assert.doesNotMatch(JSON.stringify(failed),internal);
  assert.ok((await detail(active,admin)).retryBlocked);
  await api('jobs/'+active+'/retry',{expectedAttempt:1},admin,409);
  // A pre-upgrade database can still contain a waiting row without the new withdrawal.
  pool.sql("UPDATE jobs SET status='queued' WHERE id=?").run(queued);
  await readOnly(pool,async()=>{
    const stale=await detail(queued);
    assert.equal(stale.progress.code,'authority');
    assert.equal(stale.progress.attention,true);
    assert.equal(stale.output,'');
    assert.doesNotMatch(JSON.stringify(stale),internal);
    assert.equal((await list({filter:'attention'})).total,2);
    assert.equal((await list({target:'agent'})).counts.attention,0);
  });
  assert.equal((await claim()).id,kept);
  assert.equal((await detail(queued)).progress.code,'cancelled');
  await scope(['Writer'],['Writer'],change.revision);
  await api('jobs/'+active+'/retry',{expectedAttempt:1});
  assert.equal((await detail(active)).progress.code,'ready');
  assert.equal((await detail(queued)).progress.code,'cancelled');
  const changed=await api('users/Lin/rotate',{version:1,confirmId:'Lin'});
  await list({},alice,401);
  await detail(active,alice,401);
  assert.equal((await list({},changed.token)).total,3);
  await api('users/Lin/revoke',{});
  await list({},changed.token,401);
  await detail(active,changed.token,401);
});

test('pages sort by most recent update, then reverse insertion order; counts ignore only filter and search is literal',async t=>{
  const {api,alice,join,submit,list,advance}=await fixture(t);
  await join();
  const items=[];
  for(let i=0;i<47;i++)items.push(await submit(i%2?role:direct));
  advance(1);
  for(const i of [3,4,2])await api('jobs/'+items[i]+'/cancel',{expectedAttempt:0},alice);
  const ordered=[items[4],items[3],items[2],...items.filter((_,i)=>i<2||i>4).reverse()];
  const expected={...counts,all:47,cancelled:3,queued:44};
  for(let page=1;page<=4;page++){
    const result=await list({page});
    assert.equal(result.now,start+1);
    assert.equal(result.page,page);
    assert.equal(result.pageSize,20);
    assert.equal(result.total,47);
    assert.deepEqual(result.counts,expected);
    assert.deepEqual(ids(result),ordered.slice((page-1)*20,page*20));
  }
  const narrow=await list({filter:'cancelled',target:'role',source:'manual',q:'  wRiTeR '});
  assert.deepEqual(ids(narrow),[items[3]]);
  assert.deepEqual(narrow.counts,{...counts,all:23,cancelled:1,queued:22});
  assert.deepEqual(ids(await list({q:items[8].slice(3,25).toUpperCase()})),[items[8]]);
  assert.equal((await list({filter:'failed'})).total,0);
  assert.deepEqual((await list({filter:'failed'})).counts,expected);
  assert.equal((await list({page:1_000_000})).items.length,0);
  for(const q of ['unique-instruction','private-holder','private-label','%','_','*','x'.repeat(120)])
    assert.deepEqual((await list({q})).counts,counts);
});

test('invalid progress filters, URL parameters, oversized payloads and credential-shaped strings fail without writes',async t=>{
  const {api,alice,pool,join,submit,list}=await fixture(t);
  await join();
  const id=await submit();
  await readOnly(pool,async()=>{
    await api(path,undefined,alice,405);
    await api(path+'?q=Writer',{},alice,400);
    for(const body of [null,false,[],{page:'1'},{page:0},{page:1.2},{page:1_000_001},{limit:3},{owner:'Lin'},
      {filter:null},{filter:'pending'},{filter:'resolved'},{filter:['review']},{status:'queued'},
      {source:'app'},{source:'workflow'},{source:['manual']},{target:'roles'},{target:'Writer'},{target:1},
      {q:1},{q:'\ud800'},{q:'\x7f'},{q:'bad\nquery'},{q:'x'.repeat(121)},{prompt:direct.prompt}])
      await list(body,alice,400);
    for(const q of [alice,'cp_'+secret()]){
      const invalid=await list({q},alice,400);
      assert.ok(!JSON.stringify(invalid).includes(q));
    }
    await list({q:'x'.repeat(32768)},alice,413);
    assert.deepEqual(ids(await list()),[id]);
  });
});

test('missing and stale department grants are not global; held tasks never borrow the route of a valid request',async t=>{
  const {pool,join,submit,list,detail,claim}=await fixture(t);
  await join(a,'sales');
  await join(b,'design');
  const missing=await submit(role),moved=await submit(role),valid=await submit(role);
  const alter=pool.sql('UPDATE grants SET department=? WHERE job=?');
  alter.run(null,missing);
  alter.run('design',moved);
  await readOnly(pool,async()=>{
    const result=await list();
    assert.deepEqual(ids(result),[valid,moved,missing]);
    assert.deepEqual(result.counts,{...counts,all:3,queued:3,attention:2});
    progress(result.items[0].progress,'ready');
    for(const item of result.items.slice(1)){
      progress(item.progress,'authority',{attention:true});
      assert.equal((await detail(item.id)).progress.code,'authority');
    }
    assert.doesNotMatch(JSON.stringify(result),/private-|design|sales/);
  });
  assert.equal(await claim(b),null);
  assert.equal((await claim(a)).id,valid);
  for(const id of [missing,moved])assert.equal((await detail(id)).progress.code,'cancelled');
});

test('retried work waits from its latest enqueue time and uses the new eligible assignee without revealing the previous one',async t=>{
  const {api,join,beat,node,advance,submit,claim,finish,list,detail}=await fixture(t);
  await join();
  const id=await submit(role);
  await finish(await claim(),{ok:false});
  advance(6*minute);
  await node(a,'pause');
  await join(b);
  await api('jobs/'+id+'/retry',{expectedAttempt:1});
  progress((await list()).items[0].progress,'ready',{now:start+6*minute,startedAt:start,endedAt:start});
  advance(5*minute);
  await beat(b);
  assert.equal((await detail(id)).progress.attention,false);
  advance(1);
  const queued=await detail(id);
  assert.equal(queued.progress.attention,true);
  assert.doesNotMatch(JSON.stringify(queued),internal);
  const job=await claim(b);
  assert.equal(job.id,id);
  const again=await detail(id);
  assert.equal(again.progress.attention,false);
  assert.equal(again.progress.startedAt,start+11*minute+1);
  assert.equal(again.progress.endedAt,null);
  assert.doesNotMatch(JSON.stringify(again),internal);
  await finish(job,{ok:true},b);
  const done=await detail(id);
  assert.equal(done.output,result);
  assert.deepEqual(done.progress.runs.map(r=>r.outcome),['succeeded','failed']);
  assert.doesNotMatch(JSON.stringify(done),internal);
});
