// Synthetic Worker and real loopback HTTP. Drive tick explicitly to test the hand-off
// between job state changes and workflow advancement, even at identical timestamps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,5,11,10);
const first={agent:'writer',prompt:'private-instruction'};
const role={agent:'Proof',byRole:true,skill:'Check.v2',desktop:true,pin:'mini',tag:'blue',prompt:'private-review'};
const spec={name:'投放计划',steps:[first,role]};
const counts={running:0,review:0,succeeded:0,failed:0,cancelled:0};
const ids=page=>page.items.map(w=>w.id);
const hidden=/private-|prompt|definition|output|requestId|requestKey|lease|fingerprint|hostname|credential/;
const absent={jobId:null,node:'',assignedAgent:'',attempts:null,createdAt:null,updatedAt:null};
const direct={agent:first.agent,byRole:false,skill:'',desktop:false,pin:'',tag:''};
const {prompt:_,...routed}=role;

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=token(),worker=token();
  const {pool,workflows,server}=createPoolServer({
    file:':memory:',clock:()=>now,workers:{mini:worker},admin,accountingEnv:{},recoveryEnv:{}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,key=admin,expected=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(key)headers.authorization='Bearer '+key;
    if(requestId!==undefined)headers['Idempotency-Key']=requestId;
    const response=await fetch(base+path,{headers,method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error'});
    const data=await response.json();
    assert.equal(response.headers.get('cache-control'),'no-store');
    if(Array.isArray(expected)){
      assert.ok(expected.includes(response.status),path+' '+response.status);
      return {status:response.status,data};
    }
    assert.equal(response.status,expected,path+' '+(data.error??''));
    return data;
  }
  const member=async(role,id='person-'+role)=>(await api('users',{role,id,department:'sales',agents:['writer']},admin,201)).token;
  const create=(input=spec,key,status=201,requestId)=>api('workflows',input,key,status,requestId);
  const detail=(id,key,status)=>api('workflows/'+id,undefined,key,status);
  const history=(params={},key,status)=>api('workflows/history',params,key,status);
  const receipt=(requestId,key,status)=>api('workflows/receipt',{requestId},key,status);
  const cancel=(id,cancelGuard,key,status)=>api('workflows/'+id+'/cancel',{cancelGuard},key,status);
  const send=(name,body={})=>api('worker/'+name,{id:'mini',instance:'runtime',...body},worker);
  async function connect(){
    const agents=[{id:'writer'},{id:'auditor',skills:[{name:'Check.v2',enabled:true,eligible:true}]}];
    await send('heartbeat',{agents:agents.map(a=>a.id),tags:['blue'],cpu:10,memory:20,slots:3,running:[],mock:false,
      machine:{agents,skills:[],ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'a'.repeat(64),hostname:'private-host'}});
    await api('nodes/mini/agents/auditor',{roles:['Proof'],limit:2,paused:false});
  }
  const claim=async()=>(await send('claim')).job;
  const finish=(job,result={ok:true})=>send('finish',{jobId:job.id,lease:job.lease,output:'private-response',...result});
  return {admin,worker,pool,api,member,create,detail,history,receipt,cancel,connect,claim,finish,
    tick:()=>workflows.tick(),advance:ms=>{now+=ms;}};
}

test('history, details, receipts and mutations require staff; reads neither reclaim an expired lease nor advance a workflow',async t=>{
  const {admin,worker,pool,api,member,create,detail,history,receipt,cancel,connect,claim,advance}=await fixture(t);
  const operator=await member('operator'),employee=await member('employee'),viewer=await member('viewer');
  await connect();
  const {token:app}=await api('apps',{id:'outside',name:'fixture',capabilities:[{
    id:'draft',description:'private-description',nodes:['mini'],agent:'writer'
  }]},admin,201);
  const requestId='private-request';
  const {id}=await create({...spec,requestId});
  const job=await claim();
  const before=await detail(id);
  for(const key of [admin,operator]){
    const j=await api('jobs/'+job.id,undefined,key);
    assert.deepEqual([j.workflowId,j.workflowStep,j.workflowTotal],[id,1,2]);
  }
  for(const key of [null,viewer,employee,worker,app]){
    const status=key===viewer||key===employee?403:401;
    await create(spec,key,status);
    await detail(id,key,status);
    await history({},key,status);
    await receipt(requestId,key,status);
    await cancel(id,before.cancelGuard,key,status);
  }
  advance(46_000);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const n=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{
    const current=await detail(id);
    assert.deepEqual(current,{...before,now:start+46_000});
    assert.deepEqual(await detail(id,operator),current);
    assert.equal(current.jobStatus,'running');
    const page=await history();
    assert.deepEqual(await history({},operator),page);
    assert.deepEqual(page.counts,{...counts,running:1});
    assert.deepEqual(await receipt(requestId),{id});
    await receipt(requestId,operator,404);
    const text=JSON.stringify([page,current]);
    assert.doesNotMatch(text,hidden);
    for(const key of [job.lease,admin,worker,operator,app,viewer,employee])assert.ok(!text.includes(key));
    assert.equal(changes(),n);
  }finally{pool.db.exec('PRAGMA query_only=OFF');}
});

test('concurrent starts and receipts use the current actor, normalize equivalent steps and never replay a changed request',async t=>{
  const {api,member,admin,create,detail,history,receipt,cancel}=await fixture(t);
  const operator=await member('operator'),other=await member('operator','other');
  const requestId='private-request',input={...spec,requestId};
  const results=await Promise.all([
    create(input,operator,[200,201]),create(spec,operator,[200,201],requestId),
    create(input,operator,[200,201],requestId)
  ]);
  const created=results.filter(r=>r.status===201);
  assert.equal(created.length,1);
  const {id}=created[0].data;
  assert.deepEqual(created[0].data,{id});
  assert.equal(typeof id,'string');
  for(const r of results.filter(r=>r.status===200))assert.deepEqual(r.data,{id,duplicate:true});
  assert.deepEqual(await receipt(requestId,operator),{id});
  await receipt(requestId,other,404);
  await receipt(requestId,admin,404);
  await receipt(requestId.toUpperCase(),operator,404);
  assert.deepEqual(await create({...input,name:' '+spec.name+' ',steps:[{...direct,prompt:first.prompt},role]},
    operator,200),{id,duplicate:true});
  for(const patch of [{name:'改名'},{steps:[role,first]},...[
    {prompt:'private-other'},{pin:''},{desktop:false},{byRole:false},{skill:'Check'},{tag:''}
  ].map(change=>({steps:[first,{...role,...change}]}))]){
    const problem=await create({...input,...patch},operator,409);
    assert.doesNotMatch(JSON.stringify(problem),hidden);
  }
  await create(input,operator,400,'mismatched');
  await receipt('mismatched',operator,404);
  const {id:second}=await create(spec,admin,201,requestId);
  assert.notEqual(second,id);
  assert.deepEqual(await receipt(requestId,admin),{id:second});
  assert.equal((await history()).total,2);
  assert.equal((await api('state')).jobs.length,2);
  const current=await detail(id);
  assert.equal(current.actor,'person-operator');
  await cancel(id,current.cancelGuard,operator);
  assert.deepEqual(await create(input,operator,200),{id,duplicate:true});
  assert.equal((await detail(id)).status,'cancelled');
  assert.deepEqual(await receipt(requestId,operator),{id});
  const audit=await api('audit');
  assert.deepEqual(audit.filter(a=>a.action==='workflows').map(a=>a.target),[id,second]);
  assert.doesNotMatch(JSON.stringify(audit),hidden);
  assert.notEqual((await create()).id,(await create()).id);
});

test('each step separates routing intent from actual assignment; search covers earlier tasks but excludes prompts, results and request IDs',async t=>{
  const {create,detail,history,cancel,connect,claim,finish,tick,advance}=await fixture(t);
  await connect();
  const requestId='private-id';
  const {id}=await create({...spec,requestId});
  const initial=await detail(id),jobId=initial.jobId;
  const base={id,name:spec.name,actor:'admin',step:1,total:2,jobId,status:'running',createdAt:start,
    updatedAt:start,jobStatus:'queued',attempts:0,jobUpdatedAt:start};
  assert.deepEqual((await history()).items,[base]);
  assert.equal(typeof initial.cancelGuard,'string');
  const queued={step:1,...direct,jobId,status:'queued',attempts:0,createdAt:start,updatedAt:start,node:'',assignedAgent:''};
  assert.deepEqual(initial,{...base,now:start,cancelGuard:initial.cancelGuard,steps:[
    queued,{step:2,...routed,...absent,status:'waiting'}
  ]});
  advance(10);
  const one=await claim();
  assert.equal(one.id,jobId);
  const running=await detail(id);
  assert.deepEqual(running.steps[0],{...queued,status:'running',attempts:1,updatedAt:start+10,node:'mini',assignedAgent:'writer'});
  await cancel(id,initial.cancelGuard,undefined,409);
  advance(10);
  await finish(one);
  const between=await detail(id);
  assert.equal(between.step,1);
  assert.equal(between.status,'running');
  assert.equal(between.jobStatus,'succeeded');
  assert.equal(typeof between.cancelGuard,'string');
  await cancel(id,running.cancelGuard,undefined,409);
  advance(10);
  tick();
  const next=await detail(id);
  assert.equal(next.step,2);
  assert.notEqual(next.jobId,jobId);
  assert.deepEqual(next.steps[0],between.steps[0]);
  assert.deepEqual(next.steps[1],{...queued,...routed,step:2,jobId:next.jobId,createdAt:start+30,updatedAt:start+30});
  await cancel(id,between.cancelGuard,undefined,409);
  const two=await claim();
  assert.equal(two.id,next.jobId);
  assert.equal(two.agent,'auditor');
  assert.match(two.prompt,/private-review[\s\S]*private-response/);
  const claimed=await detail(id);
  assert.equal(claimed.steps[1].assignedAgent,'auditor');
  assert.equal(claimed.steps[1].agent,'Proof');
  advance(10);
  await finish(two,{ok:true,output:'private-final'});
  assert.equal((await detail(id)).cancelGuard,null);
  await cancel(id,claimed.cancelGuard,undefined,409);
  tick();
  tick();
  const done=await detail(id);
  assert.equal(done.cancelGuard,null);
  assert.equal(done.status,'succeeded');
  assert.equal(done.jobStatus,'succeeded');
  assert.equal(done.steps[1].updatedAt,start+40);
  assert.deepEqual((await history()).items,[{...base,step:2,status:'succeeded',jobId:two.id,jobStatus:'succeeded',
    attempts:1,updatedAt:start+40,jobUpdatedAt:start+40}]);
  for(const q of [one.id.toUpperCase(),two.id.slice(3,21),id.toUpperCase(),' 放计 ','ADM'])
    assert.deepEqual(ids(await history({q})),[id]);
  for(const q of [requestId,first.prompt,role.prompt,'private-response','private-final','Check.v2','Proof','auditor','mini'])
    assert.deepEqual((await history({q})).counts,counts);
  assert.doesNotMatch(JSON.stringify([done,await history()]),hidden);
  assert.equal(await claim(),null);
});

test('cancellation checks the actual step even at the same millisecond and leaves running work to finish without spawning a successor',async t=>{
  const {api,admin,member,create,detail,history,cancel,connect,claim,finish,tick}=await fixture(t);
  const operator=await member('operator');
  await connect();
  const {id}=await create();
  const queued=await detail(id);
  const second=await create();
  const other=await detail(second.id);
  await cancel(id,other.cancelGuard,operator,409);
  await cancel(id,null,operator,409);
  const one=await claim();
  const running=await detail(id,operator);
  assert.equal(running.updatedAt,queued.updatedAt);
  assert.equal(running.jobUpdatedAt,queued.jobUpdatedAt);
  assert.notEqual(running.cancelGuard,queued.cancelGuard);
  await cancel(id,queued.cancelGuard,operator,409);
  assert.deepEqual(await detail(id),running);
  const outcomes=await Promise.all([admin,operator].map(key=>cancel(id,running.cancelGuard,key,[200,409])));
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  const stopped=await detail(id);
  assert.equal(stopped.status,'cancelled');
  assert.equal(stopped.jobStatus,'running');
  assert.equal(stopped.cancelGuard,null);
  assert.deepEqual(stopped.steps[1],{step:2,...absent,...routed,status:'skipped'});
  await finish(one);
  tick();
  assert.deepEqual((await detail(id)).steps.map(s=>s.status),['succeeded','skipped']);
  assert.equal((await detail(id)).status,'cancelled');
  assert.deepEqual(await api('workflows/'+second.id+'/cancel',{}),{ok:true}); // pre-guard clients
  assert.equal((await detail(second.id)).jobStatus,'cancelled');
  await cancel(second.id,other.cancelGuard,operator,409);
  assert.equal((await history({status:'cancelled'})).total,2);
  assert.equal(await claim(),null);
  const audit=await api('audit');
  assert.equal(audit.filter(a=>a.action==='workflows/'+id+'/cancel').length,1);
  assert.doesNotMatch(JSON.stringify(audit),hidden);
});

test('review, retry, claim and resolution invalidate earlier consent while preserving completed and skipped steps',async t=>{
  const {api,create,detail,history,cancel,connect,claim,finish,tick}=await fixture(t);
  await connect();
  const {id}=await create({...spec,steps:[first,role,first]});
  await finish(await claim());
  const between=await detail(id);
  tick();
  const two=await claim();
  const before=await detail(id);
  await cancel(id,between.cancelGuard,undefined,409);
  await finish(two,{uncertain:true});
  await cancel(id,before.cancelGuard,undefined,409);
  const unsettled=await detail(id);
  assert.equal(unsettled.jobStatus,'review');
  assert.equal(unsettled.status,'running');
  tick();
  const review=await detail(id);
  assert.equal(review.status,'review');
  assert.equal(typeof review.cancelGuard,'string');
  assert.deepEqual(review.steps.map(s=>s.status),['succeeded','review','waiting']);
  assert.deepEqual((await history()).counts,{...counts,review:1});
  await cancel(id,unsettled.cancelGuard,undefined,409);
  await api('jobs/'+two.id+'/retry',{expectedAttempt:1});
  await cancel(id,review.cancelGuard,undefined,409);
  tick();
  const queued=await detail(id);
  assert.equal(queued.status,'running');
  assert.equal(queued.jobId,two.id);
  assert.equal(queued.jobStatus,'queued');
  assert.equal(queued.attempts,1);
  assert.equal(queued.steps[1].assignedAgent,'');
  assert.equal(queued.steps[1].node,'');
  const again=await claim();
  assert.equal(again.id,two.id);
  const repeated=await detail(id);
  assert.equal(repeated.jobStatus,before.jobStatus);
  assert.equal(repeated.attempts,2);
  assert.equal(repeated.jobUpdatedAt,before.jobUpdatedAt);
  await cancel(id,before.cancelGuard,undefined,409);
  await finish(again,{uncertain:true});
  tick();
  await cancel(id,review.cancelGuard,undefined,409);
  const last=await detail(id);
  assert.deepEqual(last.steps[1],{...review.steps[1],attempts:2});
  await api('jobs/'+two.id+'/resolve',{expectedAttempt:2,note:'private-note'});
  await cancel(id,last.cancelGuard,undefined,409);
  assert.equal((await detail(id)).cancelGuard,null);
  tick();
  const closed=await detail(id);
  assert.equal(closed.status,'cancelled');
  assert.deepEqual(closed.steps.map(s=>s.status),['succeeded','cancelled','skipped']);
  assert.doesNotMatch(JSON.stringify(closed),hidden);
  assert.equal(await claim(),null);
});

test('history paginates beyond the state window, ties by newest start, and counts all states before filtering and paging',async t=>{
  const {member,create,detail,history,cancel,connect,claim,finish,tick,advance}=await fixture(t);
  await connect();
  const operator=await member('operator','OpsNorth');
  const group={...spec,name:'日度 %_ Batch'};
  const success=await create(group,operator);
  await finish(await claim());tick();
  await finish(await claim());tick();
  const failed=await create(group,operator);
  await finish(await claim(),{ok:false});
  assert.equal((await detail(failed.id)).cancelGuard,null);
  tick();
  assert.deepEqual((await detail(failed.id)).steps.map(s=>s.status),['failed','skipped']);
  const review=await create(group,operator);
  await finish(await claim(),{uncertain:true});tick();
  const stopped=await create(group,operator);
  advance(1);
  const mine=[];
  for(let i=0;i<28;i++)mine.unshift((await create(group,operator)).id);
  const rest=[];
  for(let i=0;i<171;i++)rest.unshift((await create()).id);
  advance(1);
  await cancel(stopped.id,(await detail(stopped.id)).cancelGuard,operator);
  const ordered=[...rest,...mine,stopped.id,review.id,failed.id,success.id];
  const all={running:199,review:1,succeeded:1,failed:1,cancelled:1};
  const matching={...all,running:28};
  const seen=[];
  for(let page=1;page<=10;page++){
    const data=await history({page},operator);
    assert.deepEqual(data.counts,all);
    assert.equal(data.now,start+2);
    assert.equal(data.page,page);
    assert.equal(data.pageSize,25);
    assert.equal(data.total,ordered.length);
    assert.deepEqual(ids(data),ordered.slice((page-1)*25,page*25));
    seen.push(...ids(data));
  }
  assert.deepEqual(seen,ordered);
  assert.equal(new Set(seen).size,203);
  for(const q of ['opsNORTH',' 日度 ','%_','BAtCH','_','%']){
    const data=await history({q,page:2});
    assert.deepEqual(data.counts,matching);
    assert.equal(data.total,32);
    assert.deepEqual(ids(data),ordered.slice(171+25));
    const running=await history({q,page:2,status:'running'});
    assert.deepEqual(running.counts,matching);
    assert.equal(running.total,28);
    assert.deepEqual(ids(running),mine.slice(25));
  }
  for(const [status,flow] of [['succeeded',success],['failed',failed],['review',review],['cancelled',stopped]]){
    const page=await history({q:'north',status});
    assert.deepEqual(page.counts,matching);
    assert.deepEqual(ids(page),[flow.id]);
    assert.equal(page.total,1);
  }
  assert.deepEqual((await history({q:'投放',status:'review'})).counts,{...counts,running:171});
  assert.deepEqual((await history({q:'  '})).counts,all);
  assert.equal((await history({q:'*'})).total,0);
  assert.equal((await history({q:'x'.repeat(120)})).total,0);
  assert.equal((await history({page:1_000_000})).items.length,0);
});

test('missing links, missing tasks and incomplete legacy definitions stay distinguishable without disclosing raw content',async t=>{
  const {pool,create,detail,history,cancel,tick}=await fixture(t);
  const {id}=await create();
  const old=await detail(id);
  pool.sql('DELETE FROM workflow_jobs WHERE workflowId=?').run(id);
  const lost=await detail(id);
  assert.deepEqual(lost.steps[0],{step:1,...direct,...absent,status:'missing'});
  assert.equal(lost.cancelGuard,null);
  await cancel(id,old.cancelGuard,undefined,409);
  assert.equal((await detail(id)).jobStatus,'queued');
  const orphan=await create({...spec,steps:[role,first]});
  const {jobId,cancelGuard}=await detail(orphan.id);
  pool.sql('DELETE FROM jobs WHERE id=?').run(jobId);
  const absentJob=await detail(orphan.id);
  assert.deepEqual(absentJob.steps[0],{...absent,step:1,...routed,jobId,status:'missing'});
  assert.equal(absentJob.cancelGuard,null);
  await cancel(orphan.id,cancelGuard,undefined,409);
  const result=await history({q:jobId});
  assert.deepEqual(ids(result),[orphan.id]);
  for(const item of [absentJob,result.items[0]]){
    assert.equal(item.jobStatus,null);
    assert.equal(item.attempts,null);
    assert.equal(item.jobUpdatedAt,null);
  }
  tick();
  assert.equal((await detail(orphan.id)).status,'failed');
  const bad=await create({...spec,steps:[role,first]});
  pool.sql('UPDATE workflows SET definition=? WHERE id=?').run('private-corrupt',bad.id);
  const legacy=await detail(bad.id);
  assert.deepEqual(legacy.steps[0],{step:1,...routed,jobId:legacy.jobId,createdAt:start,updatedAt:start,
    attempts:0,node:'',assignedAgent:'',status:'queued'});
  assert.equal(legacy.steps[1].status,'missing');
  assert.equal(legacy.steps[1].agent,'');
  assert.doesNotMatch(JSON.stringify(legacy),hidden);
  pool.sql('UPDATE workflows SET total=9999999 WHERE id=?').run(bad.id);
  await detail(bad.id,undefined,409);
});

test('workflow endpoints reject malformed filters, embedded credentials, invalid request IDs and URL parameters with no new work',async t=>{
  const {api,admin,member,create,detail,history,receipt}=await fixture(t);
  const operator=await member('operator');
  const {id}=await create();
  for(const body of [
    {q:1},{q:null},{q:'x'.repeat(121)},{q:'broken\ntext'},{q:'\ud800'},{q:'\x7f'},
    {page:0},{page:'1'},{page:-1},{page:1.3},{page:1_000_001},{page:null},{limit:20},{actor:'admin'},
    {status:null},{status:'RUNNING'},{status:'queued'},{status:['cancelled']},{status:'missing'},null,[],false
  ])await history(body,admin,400);
  await history({q:'x'.repeat(32768)},admin,413);
  for(const requestId of [null,23,'','bad id','bad/id','x'.repeat(65),['ok'],{},false]){
    await receipt(requestId,admin,400);
    await create({...spec,requestId},operator,400);
  }
  await api('workflows/receipt',{},admin,400);
  await api('workflows/receipt',{requestId:'valid',actor:'admin'},operator,400);
  await create(spec,admin,400,'invalid id');
  await create({...spec,steps:[first,{...role,skill:'bad/skill'}]},admin,400);
  await create({...spec,steps:[first]},admin,400);
  await create({...spec,steps:Array(13).fill(first)},admin,400);
  for(const [secret,key] of [[admin,admin],[operator,operator],['cp_'+token(),admin]]){
    const errors=[await history({q:secret},key,400),await receipt(secret,key,400),
      await create({...spec,name:secret},key,400),await create(spec,key,400,secret)];
    assert.ok(!JSON.stringify(errors).includes(secret));
  }
  for(const [path,body] of [['workflows',spec],['workflows/history',{}],['workflows/receipt',{requestId:'valid'}],
    ['workflows/'+id,undefined],['workflows/'+id+'/cancel',{}]]){
    await api(path+'?page=1',body,admin,400);
    await api(path,body===undefined?{}:undefined,admin,405);
  }
  await api('workflows/'+id+'/cancel',{guard:'invalid'},admin,400);
  await detail('unknown',admin,404);
  await receipt('unknown',operator,404);
  assert.deepEqual(ids(await history()),[id]);
  assert.equal((await detail(id)).jobStatus,'queued');
});

test('the last of twelve steps can be cancelled in queue; stopping a review keeps the uncertain job visible but blocks retry',async t=>{
  const {api,create,detail,history,cancel,connect,claim,finish,tick}=await fixture(t);
  await connect();
  const {id}=await create({...spec,steps:Array.from({length:12},(_,i)=>i%2?role:first)});
  const jobs=[];
  for(let i=0;i<11;i++){
    const job=await claim();
    assert.equal(job.agent,i%2?'auditor':'writer');
    jobs.push(job.id);
    await finish(job);tick();
  }
  const last=await detail(id);
  assert.equal(last.step,12);
  assert.equal(last.jobStatus,'queued');
  assert.equal(last.steps.length,12);
  jobs.push(last.jobId);
  assert.equal(new Set(jobs).size,12);
  assert.deepEqual(last.steps.map(s=>s.jobId),jobs);
  await cancel(id,last.cancelGuard);
  assert.deepEqual((await detail(id)).steps.map(s=>s.status),[...Array(11).fill('succeeded'),'cancelled']);
  assert.deepEqual(ids(await history({q:jobs[5]})),[id]);
  const other=await create();
  const uncertain=await claim();
  await finish(uncertain,{uncertain:true});
  tick();
  const waiting=await detail(other.id);
  assert.equal(waiting.status,'review');
  await cancel(other.id,waiting.cancelGuard);
  await api('jobs/'+uncertain.id+'/retry',{expectedAttempt:1},undefined,409);
  tick();
  const stopped=await detail(other.id);
  assert.equal(stopped.status,'cancelled');
  assert.deepEqual(stopped.steps.map(s=>s.status),['review','skipped']);
  assert.equal(await claim(),null);
});
