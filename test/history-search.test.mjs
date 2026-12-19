import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {Pool} from '../lib/pool.mjs';

const key=()=>randomBytes(32).toString('base64url');
const node='StudioBox',concrete='DeskWriter',role='EditorRole';
const ids=result=>result.jobs.map(j=>j.id);

async function fixture(t){
  const admin={...master,token:key()};
  const {server,pool,fleet,apps}=createPoolServer({admin:admin.token,workers:{[node]:key()},
    file:':memory:',clock:()=>1800000000000,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const member=(id,role='employee')=>{
    const user={id,role,agents:[concrete],department:'office'};
    return {...user,...pool.access.issue(user,master)};
  };
  const request=async(user,path,expected=200)=>{
    const response=await fetch(base+path,{headers:{authorization:'Bearer '+user.token}});
    assert.equal(response.status,expected,path);
    const text=await response.text();
    assert.ok(!text.includes(user.token));
    return JSON.parse(text);
  };
  const page=(user,params={},code)=>request(user,'jobs?'+new URLSearchParams(params),code);
  const create=(user,prompt)=>pool.access.job(user,{agent:concrete,prompt}).id;
  return {pool,fleet,apps,admin,alice:member('alice'),bob:member('bob'),operator:member('ops','operator'),
    viewer:member('viewer','viewer'),request,page,create};
}

function addNode(pool,fleet){
  fleet.heartbeat({id:node,agents:[concrete],tags:['WeeklyDigest'],instance:'fake',slots:3,cpu:1,memory:5,
    running:[],mock:false,machine:{fingerprint:'d'.repeat(64),ready:true,gateway:true,checkedAt:pool.clock(),skills:[],
      agents:[{id:concrete,skills:[{name:'content.plan',enabled:true,eligible:true}]}]}});
  fleet.settings(node,{department:'office'});
  fleet.agentSettings(node,concrete,{roles:[role],limit:2,paused:false},'admin');
}

test('personal history pages are anchored to owned jobs, including ties, arrivals and filtered older pages',async t=>{
  const {pool,alice,bob,admin,create,page,request}=await fixture(t);
  const mine=[],others=[],cancelled=[];
  function append(i){
    const id=create(alice,'月报_% +April #'+i);
    mine.push(id);
    if(i%2===0) {pool.action(id,'cancel');cancelled.push(id);}
    others.push(create(bob,'月报_% +April 同部门保密 '+i));
  }
  pool.transaction(()=>{for(let i=0;i<200;i++) append(i);});
  assert.equal((await request(alice,'state')).nextBefore,null);
  pool.transaction(()=>{for(let i=200;i<247;i++) append(i);});
  const state=await request(alice,'state');
  assert.equal(state.jobs.length,200);
  assert.equal(state.nextBefore,mine[47]);
  assert.deepEqual(state.counts,{queued:123,cancelled:124});
  assert.equal(state.reviewJobs,undefined);
  assert.deepEqual(state.events,[]);
  assert.ok(!JSON.stringify(state).includes('同部门保密'));
  assert.deepEqual(await page(alice,{limit:200}),{jobs:state.jobs,nextBefore:state.nextBefore});
  const arrival=create(alice,'新到的任务');
  create(bob,'新到的同部门保密任务');
  const second=await page(alice,{before:state.nextBefore,limit:30});
  const third=await page(alice,{before:second.nextBefore,limit:30});
  assert.equal(third.nextBefore,null);
  assert.deepEqual([...ids(state),...ids(second),...ids(third)],mine.toReversed());
  const filter={q:'月报_% +aPrIL',status:'cancelled',limit:70};
  const first=await page(alice,filter);
  const last=await page(alice,{...filter,before:first.nextBefore});
  assert.equal(first.jobs.length,70);
  assert.equal(last.nextBefore,null);
  assert.deepEqual([...ids(first),...ids(last)],cancelled.toReversed());
  assert.deepEqual(ids(pool.access.history(alice,{owner:'user:bob',limit:2})),[arrival,mine.at(-1)]);
  assert.deepEqual(await page(alice,{q:others[1]}),{jobs:[],nextBefore:null});
  assert.deepEqual(await page(alice,{before:others[1]},400),await page(alice,{before:'missing'},400));
  await request(alice,'jobs/'+others[1],404);
  assert.deepEqual(ids(await page(admin,{before:others[1],limit:1})),[mine[1]]);
});

test('keywords are literal and ASCII-insensitive, bounded to the same 320 Unicode characters as the summary',async t=>{
  const {pool,alice,admin,operator,create,page,request}=await fixture(t);
  const snippet='🗂'.repeat(319)+'尾';
  const hidden=create(alice,snippet+'摘要之后');
  pool.sql("UPDATE jobs SET status='succeeded',output=? WHERE id=?").run('仅结果可见',hidden);
  const exact=create(alice,"Sales_% +?& # 'Q1' É");
  const plain=create(alice,"SalesX0 another 'Q1' é");
  for(const user of [alice,admin,operator]){
    const all=await page(user);
    for(const q of ['','   ','　']) assert.deepEqual(await page(user,{q}),all);
    for(const q of ['%','_', '  sALeS_%  ',"+?& # 'q1'",'É',exact.toUpperCase()]) {
      assert.deepEqual(ids(await page(user,{q})),[exact]);
    }
    assert.deepEqual(ids(await page(user,{q:'é'})),[plain]);
    for(const q of ['摘要之后','尾摘','仅结果可见',"' OR 1=1 --"]) assert.deepEqual(ids(await page(user,{q})),[]);
    const match=await page(user,{q:'尾',status:'succeeded'});
    assert.deepEqual(ids(match),[hidden]);
    assert.equal(match.jobs[0].prompt,snippet);
    assert.ok(!('output' in match.jobs[0]));
    assert.deepEqual(ids(await page(user,{q:'尾',status:'queued'})),[]);
    assert.equal((await request(user,'jobs/'+hidden)).prompt,snippet+'摘要之后');
  }
});

test('job search rejects invalid or ambiguous filters before returning data and keeps the viewer read-only',async t=>{
  const {pool,viewer,alice,operator,admin,page,request,create}=await fixture(t);
  const id=create(alice,'敏感正文'+ '类'.repeat(120));
  pool.sql("UPDATE jobs SET status='review' WHERE id=?").run(id);
  for(const user of [admin,operator,alice]) {
    assert.deepEqual(ids(await page(user,{q:'类'.repeat(120)})),[id]);
    for(const q of ['类'.repeat(121),'x\n','\0','\x7f']) await page(user,{q},400);
    for(const raw of ['owner=bob','q=one&q=two','status=&status=review','before=&before=','limit=1&limit=2','oldest=1']) {
      await request(user,'jobs?'+raw,400);
    }
  }
  assert.throws(()=>pool.history({q:1}),{status:400});
  assert.throws(()=>pool.access.history(viewer,{}),{status:403});
  await page(viewer,{q:'敏感正文'},403);
  await request(viewer,'jobs/'+id,404);
  const state=await request(viewer,'state');
  assert.deepEqual(state.counts,{review:1});
  assert.equal(state.jobs[0].id,id);
  assert.equal(state.jobs[0].prompt,'已隐藏');
  for(const field of ['reviewJobs','nextBefore','attention','evidence']) assert.equal(state[field],undefined);
  assert.ok(!JSON.stringify(state).includes('敏感正文'));
  for(const user of [admin,operator]) assert.deepEqual((await request(user,'state')).reviewJobs.map(j=>j.id),[id]);
});

test('staff search sees only applicable routing fields and published app identifiers, employees cannot search hidden fields',async t=>{
  const {pool,fleet,apps,alice,admin,operator,page,request,create}=await fixture(t);
  addNode(pool,fleet);
  const own=create(alice,'本人已完成');
  const work=pool.claim(node).job;
  assert.equal(work.id,own);
  pool.finish({id:node,jobId:own,lease:work.lease,ok:true,output:'内部结果'});
  const employee=await page(alice,{q:'deskwriter'});
  assert.deepEqual(ids(employee),[own]);
  assert.equal(employee.jobs[0].node,'');
  for(const field of ['owner','lease','assignedAgent','skill','waitReason','output']) assert.ok(!(field in employee.jobs[0]));
  assert.deepEqual(employee.jobs,(await request(alice,'state')).jobs);
  assert.deepEqual(ids(await page(alice,{q:node})),[]);
  const routed=pool.create({agent:role,byRole:true,prompt:'角色派单',tag:'WeeklyDigest',skill:'content.plan',maxAttempts:2}).id;
  const attempt=pool.claim(node).job;
  assert.equal(attempt.id,routed);
  const pinned=pool.create({agent:'main',prompt:'人工指派',pin:'PinnedNode'}).id;
  const app=apps.issue({id:'NewsApp',name:'内部应用名',capabilities:[{id:'PublishCopy',description:'说明文字',
    agent:concrete,nodes:[node],approval:true}]});
  const submitted=apps.submit(apps.authenticate('Bearer '+app.token),{
    capability:'PublishCopy',prompt:'外部任务',requestId:'HiddenRequest'});
  for(const user of [admin,operator]){
    for(const q of [role,node,concrete,'weeklyDIGEST','CONTENT.plan']){
      assert.deepEqual(ids(await page(user,{q,status:'running'})),[routed]);
    }
    assert.deepEqual(ids(await page(user,{q:'pinnednode'})),[pinned]);
    for(const q of ['newsAPP','publishcopy']){
      const result=await page(user,{q,status:'pending'});
      assert.deepEqual(ids(result),[submitted.id]);
      assert.equal(result.jobs[0].appId,'NewsApp');
      assert.equal(result.jobs[0].capability,'PublishCopy');
      assert.ok(!JSON.stringify(result).includes(app.token));
    }
    for(const q of ['HiddenRequest','内部应用名','说明文字'])assert.deepEqual(ids(await page(user,{q})),[]);
  }
  for(const q of [node,role,'NewsApp','PublishCopy','PinnedNode']) assert.deepEqual(ids(await page(alice,{q})),[]);
  pool.finish({id:node,jobId:routed,lease:attempt.lease,ok:false,output:'等待自动重试'});
  for(const status of ['queued','cancelled']){
    if(status==='cancelled')pool.action(routed,'cancel');
    assert.deepEqual(ids(await page(admin,{status,q:role})),[routed]);
    for(const q of [concrete,node]) assert.deepEqual(ids(await page(admin,{status,q})),[]);
  }
});

test('oldest-first pages advance through equal timestamps without a configured application subsystem',t=>{
  const pool=new Pool({clock:()=>1800000000000});
  t.after(()=>pool.close());
  const list=Array.from({length:5},(_,i)=>pool.create({agent:'main',prompt:'case '+i}).id);
  const query={q:'Case',oldest:true,limit:2};
  const first=pool.history(query);
  const second=pool.history({...query,before:first.nextBefore});
  assert.equal(second.nextBefore,list[3]);
  const last=pool.history({...query,before:second.nextBefore});
  assert.deepEqual([...ids(first),...ids(second),...ids(last)],list);
  assert.equal(last.nextBefore,null);
});

test('closed reviews remain searchable by the actual node and concrete agent shown to staff',async t=>{
  const {pool,fleet,admin,operator,alice,page}=await fixture(t);
  addNode(pool,fleet);
  const {id}=pool.create({byRole:true,agent:role,prompt:'现场核实'});
  assert.equal(pool.claim(node).job.id,id);
  pool.sql('UPDATE jobs SET expires=? WHERE id=?').run(pool.clock(),id);
  pool.expire();
  pool.resolve(id,{note:'已核实处理',expectedAttempt:1},'admin');
  for(const user of [admin,operator]) for(const q of [node,concrete,role]){
    const result=await page(user,{q,status:'cancelled'});
    assert.deepEqual(ids(result),[id]);
    assert.equal(result.jobs[0].resolution.note,'已核实处理');
  }
  assert.deepEqual(ids(await page(alice,{q:node})),[]);
});
