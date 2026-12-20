// Real HTTP controller with an in-memory database and synthetic Workers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const path='executions/history',start=Date.UTC(2027,3,1,12),day=86_400_000;
const a='Mini-1',b='Mini-10',old='Mini-Old',writer='Writer',role='Brief';
const key=()=>randomBytes(32).toString('base64url');
const blank={all:0,jobs:0,running:0,succeeded:0,failed:0,uncertain:0,requeued:0,later:0,late:0,review:0};
const ids=page=>page.items.map(item=>item.id);
const indexes=page=>page.items.map(item=>item.attempt);
const row=(id,patch={})=>({id,attempt:1,attempts:1,node:a,agent:writer,target:writer,byRole:false,
  startedAt:start,endedAt:null,status:'running',outcome:'running',tokens:null,requeued:false,later:false,
  late:null,resolvedAt:null,...patch});
const pageOf=(items,counts,now=start)=>({now,page:1,pageSize:20,total:items.length,counts:{...blank,...counts},items});

async function fixture(t){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key(),workers={[a]:key(),[b]:key()};
  let now=start;
  const {server,pool}=createPoolServer({admin,workers:{...workers},clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,token=admin,expected=200){
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers,redirect:'error',signal:AbortSignal.timeout(5000)});
    const text=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,expected,route+' '+(r.ok?'':text));
    if(route.startsWith(path)){
      assert.doesNotMatch(text,/private-|prompt|output|lease|requestKey|fingerprint|hostname|provider|usage|resolutionNote/);
      for(const secret of [token,...Object.values(workers)])if(secret)assert.ok(!text.includes(secret));
    }
    return JSON.parse(text);
  }
  const list=(body={},token,status)=>api(path,body,token,status);
  const member=async role=>(await api('users',{id:'private-'+role,role,department:'private-sales',agents:[writer]},admin,201)).token;
  async function enroll(){
    const {invitations:[ticket]}=await api('invitations',{ids:[old]},admin,201);
    workers[old]=(await api('enroll',{id:old,code:ticket.code},null)).token;
  }
  const send=(id,action,body={},status=200)=>api('worker/'+action,{...body,id,instance:'private-'+id},workers[id],status);
  const beat=(id=a,agents=[writer])=>send(id,'heartbeat',{agents,tags:[],mock:false,slots:4,cpu:10,memory:10,running:[],
    machine:{agents:agents.map(id=>({id})),gateway:true,ready:true,managed:true,checkedAt:now,skills:[],
      fingerprint:createHash('sha256').update(id).digest('hex'),hostname:'private-host',model:'vendor/private-model'}});
  const assign=(id,agent,roles=[role])=>api('nodes/'+id+'/agents/'+agent,{paused:false,limit:2,roles});
  const submit=async(patch={},token)=>(await api('jobs',{agent:writer,prompt:'private-instruction',...patch},token,201)).id;
  async function claim(jobId,node=a,agent=writer){
    const {job}=await send(node,'claim');
    assert.equal(job?.id,jobId);
    assert.equal(job.agent,agent);
    return {jobId,lease:job.lease,node};
  }
  const finish=({jobId,lease,node},patch={ok:true})=>send(node,'finish',{jobId,lease,output:'private-result',...patch});
  const retry=(id,expectedAttempt,token)=>api('jobs/'+id+'/retry',{expectedAttempt},token);
  const resolve=(id,expectedAttempt)=>api('jobs/'+id+'/resolve',{expectedAttempt,note:'private-resolution'});
  return {admin,workers,pool,api,list,member,enroll,send,beat,assign,submit,claim,finish,retry,resolve,
    at:value=>{now=value;}};
}

async function readOnly(pool,fn){
  const writes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=writes();
  pool.db.exec('PRAGMA query_only=ON');
  try{await fn();assert.equal(writes(),before);}
  finally{pool.db.exec('PRAGMA query_only=OFF');}
}

test('staff see only actual claims; the submitting employee, viewers, Worker and application credentials cannot read history',async t=>{
  const {pool,api,admin,workers,member,beat,list,submit,claim,finish}=await fixture(t);
  const operator=await member('operator'),manager=await member('admin');
  const employee=await member('employee'),viewer=await member('viewer');
  await beat();
  await api('nodes/'+a+'/settings',{name:'private-label',department:'private-sales'});
  const {token:app}=await api('apps',{id:'External',name:'private-app',capabilities:[
    {id:'draft',description:'private-description',agent:writer,nodes:[a],approval:false}
  ]},admin,201);
  const id=await submit({},employee);
  const cancelled=await submit();
  await api('jobs/'+cancelled+'/cancel',{expectedAttempt:0});
  assert.deepEqual(await list(),pageOf([],{}));
  const lease=await claim(id);
  await readOnly(pool,async()=>{
    const expected=pageOf([row(id)],{all:1,jobs:1,running:1});
    for(const token of [admin,manager,operator]){
      const data=await list({},token);
      assert.deepEqual(data,expected);
      assert.ok(!JSON.stringify(data).includes(lease.lease));
      assert.deepEqual(await list({filter:'running'},token),expected);
    }
    for(const token of [employee,viewer,workers[a],app,null]){
      const denied=await list({},token,token===viewer||token===employee?403:401);
      assert.ok(!JSON.stringify(denied).includes(id));
    }
  });
  await finish(lease,{ok:true,usage:{provider:'private-vendor',model:'private-model',input:7,output:8}});
  const expected=pageOf([row(id,{outcome:'succeeded',status:'succeeded',tokens:15,endedAt:start})],{all:1,jobs:1,succeeded:1});
  assert.deepEqual(await list({filter:'succeeded'},operator),expected);
  assert.deepEqual(await list({filter:'running'}),{...expected,total:0,items:[]});
  await api('users/private-operator/revoke',{});
  await list({},operator,401);
});

test('manual retries preserve the former role member and removed device, even after a new assignment and role change',async t=>{
  const {api,pool,member,enroll,beat,assign,submit,claim,finish,list,at,retry}=await fixture(t);
  const operator=await member('operator');
  await enroll();
  await beat(old);
  await assign(old,writer);
  const id=await submit({agent:role,byRole:true});
  const first=await claim(id,old);
  at(start+5);
  await finish(first,{ok:false,usage:{total:0}});
  const failed=row(id,{node:old,target:role,byRole:true,outcome:'failed',status:'failed',endedAt:start+5,tokens:0});
  assert.deepEqual(await list(),pageOf([failed],{all:1,jobs:1,failed:1},start+5));
  await api('nodes/'+old+'/revoke',{});
  assert.ok(!(await api('state')).nodes.some(n=>n.id===old));
  await beat(b,['Writer2']);
  await assign(b,'Writer2');
  await retry(id,1,operator);
  const waiting=await list({node:old});
  assert.deepEqual(waiting.items,[{...failed,status:'queued'}]);
  assert.equal(waiting.counts.later,0);
  at(start+10);
  const second=await claim(id,b,'Writer2');
  assert.deepEqual((await list({filter:'later'})).items,[{...failed,status:'running',attempts:2,later:true}]);
  at(start+20);
  await finish(second,{ok:true,usage:{total:19}});
  await assign(b,'Writer2',['Edited']);
  const one={...failed,status:'succeeded',attempts:2,later:true};
  const two=row(id,{attempt:2,attempts:2,node:b,agent:'Writer2',target:role,byRole:true,startedAt:start+10,
    endedAt:start+20,outcome:'succeeded',status:'succeeded',tokens:19});
  const expected=pageOf([two,one],{all:2,jobs:1,succeeded:1,failed:1,later:1},start+20);
  await readOnly(pool,async()=>{
    for(const body of [{},{q:'  BRieF '},{q:id.toUpperCase()},{target:'role'},{q:'writ'}])
      assert.deepEqual(await list(body,operator),expected);
    assert.deepEqual(await list({node:old,agent:writer,target:'role',period:'24h',q:'brIEf',filter:'later'}),
      pageOf([one],{all:1,jobs:1,failed:1,later:1},start+20));
    assert.deepEqual((await list({node:b,agent:'Writer2'})).items,[two]);
    assert.deepEqual((await list({q:'mini-ol'})).items,[one]);
    assert.deepEqual((await list({filter:'failed'})).items,[one]);
    assert.deepEqual((await list({filter:'requeued'})).counts,expected.counts);
    for(const body of [{node:old,agent:'Writer2'},{node:b,agent:writer},{node:old.toLowerCase()},{agent:role},
      {agent:'writer'},{q:'edited'},{target:'agent'},{node:a}])assert.deepEqual(await list(body),pageOf([],{},start+20));
  });
});

test('automatic requeue, an uncertain attempt and manual closure preserve separate outcome and whole-job counts',async t=>{
  const {pool,api,beat,list,submit,claim,finish,resolve,at}=await fixture(t);
  await beat();
  const id=await submit({maxAttempts:2});
  await finish(await claim(id),{ok:false,usage:{total:3}});
  const failed=row(id,{outcome:'failed',status:'queued',requeued:true,endedAt:start,tokens:3});
  assert.deepEqual(await list({filter:'requeued'}),pageOf([failed],{all:1,jobs:1,failed:1,requeued:1}));
  const next=await claim(id);
  at(start+4);
  await finish(next,{uncertain:true});
  const reviewed=[row(id,{attempt:2,attempts:2,endedAt:start+4,outcome:'uncertain',status:'review'}),
    {...failed,attempts:2,later:true,status:'review'}];
  const global={all:2,jobs:1,failed:1,uncertain:1,review:2,requeued:1,later:1};
  await readOnly(pool,async()=>{
    assert.deepEqual(await list({filter:'review'}),pageOf(reviewed,global,start+4));
    for(const [filter,i] of [['later',1],['requeued',1],['failed',1],['uncertain',0]])
      assert.deepEqual(await list({filter}),pageOf([reviewed[i]],global,start+4));
  });
  at(start+9);
  await resolve(id,2);
  const closed=reviewed.map(r=>({...r,status:'cancelled',resolvedAt:start+9}));
  assert.deepEqual(await list(),pageOf(closed,{...global,review:0},start+9));
  assert.equal((await list({filter:'review'})).total,0);
  assert.equal((await list({q:'private-resolution'})).total,0);
  assert.equal((await api('jobs/'+id)).status,'cancelled');
});

test('an overdue lease stays open on reads and a late result only enriches the lost attempt after successful replay elsewhere',async t=>{
  const {pool,api,beat,list,submit,claim,finish,at}=await fixture(t);
  await beat();
  const id=await submit({maxAttempts:2,safeToReplay:true});
  const lost=await claim(id);
  at(start+45000);
  await readOnly(pool,async()=>{
    assert.deepEqual(await list(),pageOf([row(id)],{all:1,jobs:1,running:1},start+45000));
    assert.equal((await api('jobs/'+id)).status,'running');
  });
  await beat(b);
  const first=row(id,{outcome:'uncertain',status:'queued',endedAt:start+45000,requeued:true});
  assert.deepEqual((await list()).items,[first]);
  at(start+45001);
  const live=await claim(id,b);
  at(start+45002);
  await finish(live,{ok:true,usage:{total:71}});
  const one={...first,attempts:2,later:true,status:'succeeded'};
  const two=row(id,{node:b,attempt:2,attempts:2,startedAt:start+45001,endedAt:start+45002,
    outcome:'succeeded',status:'succeeded',tokens:71});
  assert.deepEqual((await list()).items,[two,one]);
  await beat();
  at(start+45006);
  const delivery={ok:false,durable:true,output:'private-late-evidence',usage:{total:17}};
  assert.deepEqual(await finish(lost,delivery),{ok:true,late:true});
  assert.deepEqual(await finish(lost,delivery),{ok:true,duplicate:true});
  const late={receivedAt:start+45006,outcome:'failed',tokens:17};
  const updated={...one,tokens:17,late};
  const counts={all:2,jobs:1,succeeded:1,uncertain:1,requeued:1,later:1,late:1};
  await readOnly(pool,async()=>{
    assert.deepEqual(await list(),pageOf([two,updated],counts,start+45006));
    assert.deepEqual(await list({filter:'late'}),pageOf([updated],counts,start+45006));
    assert.deepEqual(await list({node:b,filter:'late'}),pageOf([],{all:1,jobs:1,succeeded:1},start+45006));
    assert.deepEqual(await list({node:a,filter:'requeued'}),pageOf([updated],{...counts,all:1,succeeded:0},start+45006));
    assert.deepEqual((await api('jobs/'+id+'/attempts')).runs.map(r=>r.late??null),[null,late]);
    assert.equal((await list({q:'private-late-evidence'})).total,0);
  });
});

test('exact filters distinguish similar device and agent IDs, direct names and requested roles; q is a literal substring',async t=>{
  const {beat,list,assign,submit,claim,finish,at}=await fixture(t);
  await beat(a,[writer,'Writer2',role]);
  await beat(b,['writer',writer]);
  await assign(a,writer);
  await assign(b,'writer',['Briefing']);
  async function run(ms,node,agent,requested){
    at(start+ms);
    const id=await submit({agent:requested??agent,pin:node,byRole:!!requested});
    await finish(await claim(id,node,agent));
    return id;
  }
  const one=await run(1,a,writer);
  const similar=await run(2,a,'Writer2');
  const literal=await run(3,a,role);
  const via=await run(4,a,writer,role);
  const lower=await run(5,b,'writer','Briefing');
  const another=await run(6,b,writer);
  for(const [query,expected] of [
    [{node:a},[via,literal,similar,one]],
    [{agent:writer},[another,via,one]],
    [{node:a,agent:writer,target:'agent'},[one]],
    [{node:b,agent:'writer'},[lower]],
    [{agent:role},[literal]],
    [{target:'role',q:'brief'},[lower,via]],
    [{target:'agent',q:'brief'},[literal]],
    [{q:'MINI-1'},[another,lower,via,literal,similar,one]],
    [{q:'wRiTeR'},[another,lower,via,similar,one]],
    [{q:lower.slice(9,25).toUpperCase()},[lower]],
    [{period:'7d',agent:writer,node:a,q:'bri',target:'role',filter:'succeeded'},[via]]
  ]){
    const result=await list(query);
    assert.deepEqual(ids(result),expected);
    const all=expected.length;
    assert.deepEqual(result.counts,{...blank,all,jobs:all,succeeded:all});
  }
  for(const q of ['%','_','*','private-instruction','private-result','private-host','private-model','x'.repeat(120)])
    assert.equal((await list({q})).total,0);
});

test('periods are closed start-time windows in milliseconds, independent of completion time and later clock corrections',async t=>{
  const {at,list,beat,submit,claim,finish}=await fixture(t);
  const timestamps=[-30*day-1,-30*day,-7*day-1,-7*day,-day-1,-day,-1,0,1];
  const rows=[];
  for(const offset of timestamps){
    at(start+offset);
    await beat();
    const id=await submit();
    const job=await claim(id);
    at(start+offset+1);
    await finish(job);
    rows.unshift({id,offset});
  }
  at(start);
  assert.deepEqual(ids(await list()),rows.map(r=>r.id));
  for(const [period,n] of [['24h',1],['7d',7],['30d',30]]){
    const matching=rows.filter(r=>r.offset>=-n*day&&r.offset<=0),all=matching.length;
    const result=await list({period});
    assert.deepEqual(ids(result),matching.map(r=>r.id));
    assert.deepEqual(result.counts,{...blank,all,jobs:all,succeeded:all});
    assert.equal(result.items.at(-1).startedAt,start-n*day);
    assert.equal(result.items[0].startedAt,start);
    assert.deepEqual(await list({period,filter:'running'}),{...result,total:0,items:[]});
  }
});

test('pre-upgrade jobs with usage but no attempt record are not reconstructed, and subsequent attempts keep the real ordinal',async t=>{
  const {pool,api,beat,list,submit,claim,finish,retry,at}=await fixture(t);
  await beat();
  const missing=await submit();
  await finish(await claim(missing),{ok:true,usage:{total:46}});
  const retried=await submit();
  await finish(await claim(retried),{ok:false,usage:{total:50}});
  // A database upgraded from a controller which kept usage but did not yet
  // capture the assigned node, member and lease start as one immutable row.
  assert.equal(pool.sql('DELETE FROM job_attempts').run().changes,2);
  assert.equal(pool.sql('SELECT count(*) n FROM usage_runs').get().n,2);
  await readOnly(pool,async()=>{
    assert.deepEqual(await list(),pageOf([],{}));
    assert.equal((await api('jobs/'+missing+'/attempts')).missing,1);
  });
  at(start+10);
  await retry(retried,1);
  const latest=await claim(retried);
  assert.deepEqual((await list()).items,[row(retried,{attempt:2,attempts:2,startedAt:start+10})]);
  await finish(latest);
  const recorded=row(retried,{attempt:2,attempts:2,startedAt:start+10,endedAt:start+10,
    outcome:'succeeded',status:'succeeded'});
  assert.deepEqual(await list(),pageOf([recorded],{all:1,jobs:1,succeeded:1},start+10));
  assert.deepEqual(await list({q:missing}),pageOf([],{},start+10));
  const trace=await api('jobs/'+retried+'/attempts');
  assert.equal(trace.missing,1);
  assert.equal(trace.runs.length,1);
  assert.equal(trace.runs[0].tokens,null);
});

test('paging breaks same-millisecond ties by job ID then attempt, and jobs are counted distinctly across all matching attempts',async t=>{
  const {pool,beat,list,submit,claim,finish}=await fixture(t);
  await beat();
  const jobs=[];
  for(let i=0;i<15;i++){
    const id=await submit({maxAttempts:3});
    for(let n=1;n<=3;n++)await finish(await claim(id),{ok:n===3});
    jobs.push(id);
  }
  const all=jobs.sort().reverse().flatMap(id=>[3,2,1].map(attempt=>[id,attempt]));
  const expected={...blank,all:45,jobs:15,failed:30,succeeded:15,requeued:30,later:30};
  await readOnly(pool,async()=>{
    for(const filter of ['','later','failed','succeeded','review']){
      const matching=all.filter(([,n])=>!filter||(filter==='succeeded'?n===3:filter!=='review'&&n!==3));
      for(let page=1;page<=4;page++){
        const data=await list({page,filter});
        assert.equal(data.total,matching.length);
        assert.equal(data.page,page);
        assert.equal(data.pageSize,20);
        assert.deepEqual(data.counts,expected);
        assert.deepEqual(data.items.map(r=>[r.id,r.attempt]),matching.slice((page-1)*20,page*20));
      }
    }
    assert.deepEqual(indexes(await list({q:jobs[6]})),[3,2,1]);
    const beyond=await list({page:1_000_000});
    assert.deepEqual(beyond.items,[]);
    assert.deepEqual(beyond.counts,expected);
  });
});

test('malformed queries, credentials, invalid IDs and alternate methods are rejected without mutating even stale leases',async t=>{
  const {admin,pool,api,beat,list,submit,claim,at}=await fixture(t);
  await beat();
  const id=await submit();
  await claim(id);
  at(start+50000);
  await readOnly(pool,async()=>{
    await api(path,undefined,admin,405);
    for(const suffix of ['?q=x','?q=','?page=1'])await api(path+suffix,{},admin,400);
    for(const body of [null,[],1,'string',{page:0},{page:-1},{page:1.5},{page:'1'},{page:1000001},
      {pageSize:20},{role:'draft'},{period:7},{period:'1d'},{period:'toString'},{period:'__proto__'},
      {filter:'cancelled'},{filter:'constructor'},{filter:['later']},{filter:null},{target:'roles'},{target:false},
      {node:[]},{node:null},{agent:0},{agent:{}},{node:' Mini-1'},{agent:'-a'},{node:'a/b'},{agent:'x'.repeat(65)},
      {q:false},{q:'x'.repeat(121)},{q:'bad\nquery'},{q:'\ud800'},{q:'\x7f'}])
      await list(body,admin,400);
    for(const field of ['agent','node','q']){
      for(const credential of [admin,'cp_'+key()]){
        const rejected=await list({[field]:'a'+credential+'b'},admin,400);
        assert.ok(!JSON.stringify(rejected).includes(credential));
      }
    }
    await list({q:'x'.repeat(32768)},admin,413);
    assert.equal((await list({node:'x'.repeat(64)})).total,0);
    assert.deepEqual(await list({node:'',agent:'',q:'',target:'',filter:'',period:'',page:1}),
      pageOf([row(id)],{all:1,jobs:1,running:1},start+50000));
  });
});

test('a late success without reported tokens is counted after manual closure, without a later attempt or a status change',async t=>{
  const {pool,api,member,beat,list,submit,claim,finish,resolve,at}=await fixture(t);
  const operator=await member('operator');
  await beat();
  const id=await submit();
  const original=await claim(id);
  at(start+45001);
  await beat();
  assert.equal((await list({filter:'review'})).total,1);
  at(start+45002);
  await resolve(id,1);
  at(start+45003);
  assert.deepEqual(await finish(original,{durable:true,ok:true,output:'private-late-success'}),{ok:true,late:true});
  const expected=row(id,{endedAt:start+45001,status:'cancelled',outcome:'uncertain',resolvedAt:start+45002,
    late:{receivedAt:start+45003,outcome:'succeeded',tokens:null}});
  const counts={all:1,jobs:1,uncertain:1,late:1};
  await readOnly(pool,async()=>{
    assert.deepEqual(await list({filter:'late'},operator),pageOf([expected],counts,start+45003));
    for(const filter of ['succeeded','requeued','later','review'])
      assert.deepEqual(await list({filter}),pageOf([],counts,start+45003));
    assert.equal((await api('jobs/'+id)).status,'cancelled');
  });
});
