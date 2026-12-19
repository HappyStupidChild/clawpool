import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {attempts} from '../lib/attempts.mjs';
import {snapshot,recover} from '../lib/snapshot.mjs';

const beat={id:'a',agents:['main'],tags:[],slots:4,mock:false,cpu:3,memory:10,running:[]};
const task={agent:'main',prompt:'private-request'};
const reply=(job,data={ok:true},id='a')=>({id,jobId:job.id,lease:job.lease,output:'private-result',...data});
const lease=j=>({id:j.id,lease:j.lease});
const trace=(pool,id,query)=>attempts(pool,id,new URLSearchParams(query));
function fixture(t){
  let now=100000;
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  p.heartbeat(beat);
  return {p,advance:ms=>now+=ms};
}
function scratch(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'attempts-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('a standalone Pool records only dispatch metadata, once per accepted lease',t=>{
  const {p,advance}=fixture(t);
  const {id}=p.create(task,'request-key');
  const base={id,now:100000,attempts:0,status:'queued',missing:0,nextBefore:null,runs:[]};
  assert.deepEqual(attempts(p,id),base);
  const job=p.claim('a').job;
  const run={attempt:1,node:'a',agent:'main',startedAt:100000,endedAt:null,outcome:'running',requeued:false,tokens:null};
  assert.deepEqual(trace(p,id),{...base,attempts:1,status:'running',runs:[run]});
  assert.throws(()=>p.finish(reply(job,{ok:true},'b')),{status:409});
  assert.throws(()=>p.finish({...reply(job),lease:'old'}),{status:409});
  advance(1500);
  assert.deepEqual(p.finish(reply(job)),{ok:true});
  assert.throws(()=>p.finish(reply(job,{ok:false})),{status:409});
  p.expire();
  assert.deepEqual(trace(p,id),{...base,attempts:1,status:'succeeded',now:101500,
    runs:[{...run,endedAt:101500,outcome:'succeeded'}]});
  const log=JSON.stringify(p.sql('SELECT * FROM job_attempts').all());
  for(const opaque of [job.lease,'private-request','private-result','request-key'])assert.ok(!log.includes(opaque));
});

test('each role attempt keeps its concrete Mac, Agent and usage through automatic and manual retry',t=>{
  const {p,advance}=fixture(t);
  const fleet=new Fleet(p),account=new Accounting(p,{});
  for(const [id,agents] of [['a',['alpha','beta']],['b',['gamma']]]){
    fleet.heartbeat({...beat,id,instance:id,agents,machine:{ready:true,gateway:true,checkedAt:p.clock(),
      fingerprint:id.repeat(64),agents:agents.map(id=>({id})),skills:[]}});
    for(const agent of agents)fleet.agentSettings(id,agent,{roles:['news'],limit:1,paused:false},'admin');
  }
  const {id}=p.create({agent:'news',byRole:true,maxAttempts:2,prompt:'fixture'});
  function execute(node,agent,ok,usage){
    const {job}=p.claim(node);
    assert.equal(job.agent,agent);
    const result=reply(job,{ok,usage},node);
    advance(500);
    p.transaction(()=>{p.finish(result);account.record(result);});
    return job;
  }
  const a=execute('a','alpha',false,{input:2,output:3});
  assert.equal(p.get(id).status,'queued');
  const b=execute('b','gamma',false);
  assert.equal(p.get(id).status,'failed');
  const prior=trace(p,id).runs;
  p.action(id,'retry',2);
  assert.deepEqual(trace(p,id).runs,prior);
  assert.throws(()=>p.finish(reply(a)),{status:409});
  assert.throws(()=>p.finish(reply(b,{ok:true},'b')),{status:409});
  execute('a','beta',true,{total:0});
  assert.deepEqual(trace(p,id).runs,[
    {attempt:3,node:'a',agent:'beta',startedAt:101000,endedAt:101500,outcome:'succeeded',requeued:false,tokens:0},
    {attempt:2,node:'b',agent:'gamma',startedAt:100500,endedAt:101000,outcome:'failed',requeued:false,tokens:null},
    {attempt:1,node:'a',agent:'alpha',startedAt:100000,endedAt:100500,outcome:'failed',requeued:true,tokens:5}
  ]);
  assert.deepEqual(trace(p,id).runs.slice(1),prior);
});

test('lost leases record uncertainty, controlled replay and review without accepting late reports',t=>{
  const {p,advance}=fixture(t);
  const {id}=p.create({...task,safeToReplay:true,maxAttempts:2});
  const first=p.claim('a').job;
  advance(45000);
  assert.throws(()=>p.finish(reply(first)),{status:409});
  p.expire();
  p.expire();
  assert.equal(trace(p,id).status,'queued');
  assert.deepEqual(trace(p,id).runs,[{attempt:1,node:'a',agent:'main',startedAt:100000,
    endedAt:145000,outcome:'uncertain',requeued:true,tokens:null}]);
  p.heartbeat(beat);
  const second=p.claim('a').job;
  assert.notEqual(second.lease,first.lease);
  advance(10000);
  assert.deepEqual(p.heartbeat({...beat,running:[{...lease(first),extra:'ignore'},lease(second)]}),
    {ok:true,invalidated:[lease(first)]});
  assert.throws(()=>p.finish(reply(first)),{status:409});
  advance(40000);
  p.expire();
  assert.equal(trace(p,id).status,'running');
  advance(5000);
  p.expire();
  const report=trace(p,id);
  assert.equal(report.status,'review');
  assert.deepEqual(report.runs.map(r=>[r.outcome,r.endedAt,r.requeued]),[
    ['uncertain',200000,false],['uncertain',145000,true]
  ]);
  p.resolve(id,{expectedAttempt:2,note:'confirmed externally'},'admin');
  assert.deepEqual(trace(p,id).runs,report.runs);
});

test('renewal reports only supplied stale pairs and cannot extend the execution deadline',t=>{
  const {p,advance}=fixture(t);
  const {id}=p.create({...task,timeoutSec:30});
  const active=lease(p.claim('a').job);
  const wrong={id,lease:'obsolete'},other={id:'missing',lease:'unknown'};
  assert.deepEqual(p.heartbeat({...beat,running:[active]}),{ok:true});
  assert.deepEqual(p.heartbeat({...beat,id:'b',running:[wrong]}),{ok:true,invalidated:[wrong]});
  advance(40000);
  assert.deepEqual(p.heartbeat({...beat,running:[wrong,active,other]}),{ok:true,invalidated:[wrong,other]});
  advance(20000);
  assert.deepEqual(p.heartbeat({...beat,running:[active]}),{ok:true,invalidated:[active]});
  p.expire();
  assert.equal(trace(p,id).status,'review');
  assert.equal(trace(p,id).runs[0].endedAt,160000);
});

test('uncertain reports are exclusive with ok and ordinary jobs go to review despite remaining attempts',t=>{
  const {p}=fixture(t);
  const {id}=p.create({...task,maxAttempts:3});
  const first=p.claim('a').job;
  for(const bad of [{},{uncertain:false},{ok:true,uncertain:true},{ok:false,uncertain:true},
    {ok:undefined,uncertain:true},{ok:false,uncertain:1},{uncertain:true,output:null}]){
    assert.throws(()=>p.finish(reply(first,bad)),{status:400});
  }
  assert.equal(trace(p,id).runs[0].outcome,'running');
  p.finish(reply(first,{uncertain:true}));
  assert.equal(p.get(id).status,'review');
  assert.equal(trace(p,id).runs[0].outcome,'uncertain');
  assert.equal(trace(p,id).runs[0].requeued,false);
  assert.throws(()=>p.finish(reply(first,{uncertain:true})),{status:409});
  p.action(id,'retry',1);
  const second=p.claim('a').job;
  p.finish(reply(second));
  assert.deepEqual(trace(p,id).runs.map(r=>[r.outcome,r.requeued]),[['succeeded',false],['uncertain',false]]);
});

test('uncertain retries require both replay consent and current permission, and stop at the bound',t=>{
  const {p,advance}=fixture(t);
  const input={...task,maxAttempts:2,safeToReplay:true};
  const {id}=p.create(input);
  for(let i=0;i<2;i++)p.finish(reply(p.claim('a').job,{uncertain:true}));
  assert.equal(trace(p,id).status,'review');
  assert.deepEqual(trace(p,id).runs.map(r=>[r.outcome,r.requeued]),[['uncertain',false],['uncertain',true]]);
  for(const expired of [false,true]){
    const job=p.create(input);
    const current=p.claim('a').job;
    p.sql('INSERT INTO integration_holds VALUES(?)').run(job.id);
    if(expired){advance(46000);p.expire();}
    else p.finish(reply(current,{uncertain:true}));
    assert.equal(trace(p,job.id).status,'review');
    assert.equal(trace(p,job.id).runs[0].requeued,false);
  }
});

test('the local exclusion list skips unacknowledged work without consuming another attempt',t=>{
  const {p}=fixture(t);
  const {id}=p.create({...task,priority:9,maxAttempts:2});
  p.finish(reply(p.claim('a').job,{ok:false}));
  const second=p.create(task);
  for(const invalid of [null,'x',{},['invalid id'],[null],Array(65).fill('x')])
    assert.throws(()=>p.claim('a',invalid),{status:400});
  const list=[id,...Array.from({length:63},(_,i)=>'pending-'+i)];
  assert.equal(p.claim('a',list).job.id,second.id);
  assert.equal(p.claim('a',list).job,null);
  assert.equal(trace(p,id).attempts,1);
  assert.equal(p.claim('a').job.id,id);
  assert.equal(trace(p,id).attempts,2);
});

test('trace writes stay atomic with claims, reports and expiration, even without an HTTP transaction',t=>{
  const {p,advance}=fixture(t);
  const {id}=p.create(task);
  const abort=event=>p.db.exec('CREATE TRIGGER simulate_failure BEFORE '+event+
    " ON job_attempts BEGIN SELECT RAISE(ABORT,'trace write failed'); END");
  const clear=()=>p.db.exec('DROP TRIGGER simulate_failure');
  abort('INSERT');
  assert.throws(()=>p.claim('a'),/trace write failed/);
  assert.equal(p.get(id).status,'queued');
  assert.equal(trace(p,id).attempts,0);
  clear();
  const job=p.claim('a').job;
  abort('UPDATE');
  assert.throws(()=>p.finish(reply(job)),/trace write failed/);
  assert.equal(p.get(id).status,'running');
  advance(46000);
  assert.throws(()=>p.expire(),/trace write failed/);
  assert.equal(p.get(id).status,'running');
  assert.equal(trace(p,id).runs[0].endedAt,null);
  clear();
  p.expire();
  assert.equal(p.get(id).status,'review');
  assert.equal(trace(p,id).runs[0].outcome,'uncertain');
});

test('history pages use exclusive attempt numbers even as newer retries arrive',t=>{
  const {p}=fixture(t);
  const {id}=p.create(task);
  for(let i=1;i<=42;i++){
    if(i>1)p.action(id,'retry',i-1);
    p.finish(reply(p.claim('a').job,{ok:false}));
  }
  const page1=trace(p,id);
  assert.equal(page1.nextBefore,23);
  assert.equal(page1.runs.length,20);
  p.action(id,'retry',42);
  p.claim('a');
  const page2=trace(p,id,{before:page1.nextBefore});
  assert.equal(page2.nextBefore,3);
  assert.equal(page2.attempts,43);
  assert.equal(page2.missing,0);
  const page3=trace(p,id,{before:page2.nextBefore});
  assert.equal(page3.nextBefore,null);
  assert.equal(page3.runs.length,2);
  assert.deepEqual([...page1.runs,...page2.runs,...page3.runs].map(r=>r.attempt),Array.from({length:42},(_,i)=>42-i));
  assert.deepEqual(trace(p,id,'before=1').runs,[]);
  for(const q of ['before=0','before=-1','before=01','before=1.5','before=1e2','before=','before=+2',
    'before=9007199254740992','before=3&before=4','before=4&limit=2','q=1','limit=20']){
    assert.throws(()=>trace(p,id,q),{status:400});
  }
  assert.throws(()=>trace(p,'missing'),{status:404});
});

test('pre-upgrade history and in-flight claims stay explicitly missing even when usage exists',t=>{
  const file=join(scratch(t),'legacy.db');
  let p=new Pool({file});
  t.after(()=>p.close());
  const account=new Accounting(p,{});
  p.heartbeat(beat);
  const finished=p.create(task);
  const accepted=reply(p.claim('a').job,{ok:true,usage:{total:103}});
  p.finish(accepted);
  account.record(accepted);
  const active=p.create(task);
  const first=p.claim('a').job;
  // Keep the same job counter and billing records as a controller without a trace table.
  p.db.exec('DROP TABLE job_attempts');
  p.close();
  p=new Pool({file});
  for(const {id} of [finished,active]){
    const report=trace(p,id);
    assert.equal(report.attempts,1);
    assert.equal(report.missing,1);
    assert.deepEqual(report.runs,[]);
  }
  p.finish(reply(first,{ok:false}));
  assert.equal(trace(p,active.id).missing,1);
  p.action(active.id,'retry',1);
  const next=p.claim('a').job;
  p.close();
  p=new Pool({file});
  assert.equal(trace(p,active.id).runs[0].outcome,'running');
  p.finish(reply(next));
  const report=trace(p,active.id);
  assert.equal(report.missing,1);
  assert.equal(report.attempts,2);
  assert.equal(report.runs.length,1);
  assert.equal(report.runs[0].attempt,2);
  assert.equal(report.runs[0].outcome,'succeeded');
  assert.equal(trace(p,active.id,'before=2').missing,1);
});

test('snapshot recovery closes only outstanding traces as uncertain and accepts older snapshots',async t=>{
  const dir=scratch(t);
  const env={SNAPSHOT_DIR:join(dir,'backups'),SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  const p=new Pool({file:join(dir,'source.db')});
  t.after(()=>p.close());
  p.heartbeat(beat);
  const completed=p.create(task);
  p.finish(reply(p.claim('a').job));
  const {id}=p.create({...task,maxAttempts:3,safeToReplay:true});
  const active=p.claim('a').job;
  const report=await recover(await snapshot(p.db,env),join(dir,'restore'),env);
  const restored=new Pool({file:report.output});
  t.after(()=>restored.close());
  const history=trace(restored,id);
  assert.equal(history.status,'review');
  assert.equal(history.runs[0].endedAt,restored.get(id).updatedAt);
  assert.equal(history.runs[0].outcome,'uncertain');
  assert.equal(history.runs[0].requeued,false);
  assert.throws(()=>restored.finish(reply(active)),{status:409});
  assert.equal(trace(p,id).runs[0].outcome,'running');
  assert.deepEqual(trace(restored,completed.id).runs,trace(p,completed.id).runs);
  p.db.exec('DROP TABLE job_attempts');
  const previous=await recover(await snapshot(p.db,env),join(dir,'older'),env);
  const legacy=new Pool({file:previous.output});
  t.after(()=>legacy.close());
  assert.equal(trace(legacy,id).status,'review');
  assert.equal(trace(legacy,id).missing,1);
  assert.deepEqual(trace(legacy,id).runs,[]);
});
