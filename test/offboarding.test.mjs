import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Workflows} from '../lib/business.mjs';
import {Schedules} from '../lib/schedules.mjs';
import {Templates} from '../lib/templates.mjs';
import {prepareTrials,startTrials} from '../lib/trials.mjs';
import {trialVersion} from '../lib/trial-target.mjs';
import {offboard,offboardingPreview} from '../lib/offboarding.mjs';

const initial=Date.UTC(2027,0,5,8,59,55);
const task={agent:'main',prompt:'private job'};
const draft={name:'private draft',prompt:'private words'};
const empty={queued:0,running:0,plans:0,operations:0,runningOperations:0,workflows:0,files:0,templates:0};

function fixture(t,modules=true){
  let now=initial;
  const p=new Pool({clock:()=>now});
  t.after(()=>p.close());
  const access=new Access(p);
  function createUser(id){
    access.issue({id,role:'operator'},master);
    return access.identity(id);
  }
  const owner=createUser('Staff'),peer=createUser('Staff2');
  const preview=(actor=owner)=>offboardingPreview(p,actor.id);
  const stop=()=>{
    const {confirmation,version}=access.lifecycle(owner.id,master);
    return access.revoke(owner.id,master,{confirmId:owner.id,version,confirmation});
  };
  const job=(actor=owner)=>access.job(actor,task).id;
  const claim=()=>p.claim('a').job;
  const finish=(work,result={ok:true})=>p.finish({id:'a',jobId:work.id,lease:work.lease,output:'CLAWPOOL_OK',...result});
  const ctx={p,access,owner,peer,preview,stop,job,claim,finish,advance:ms=>now+=ms};
  if(!modules)return ctx;
  const fleet=new Fleet(p),s=new Schedules(p,access),templates=new Templates(p,access),flows=new Workflows(p);
  prepareTrials(p);
  const beat=(id='a',patch={})=>fleet.heartbeat({id,instance:id,slots:12,tags:[],agents:['main','editor'],
    cpu:1,memory:4,running:[],mock:false,machine:{fingerprint:id.repeat(64),ready:true,gateway:true,managed:true,
      version:'2026.12.14',checkedAt:now,agents:[{id:'main'},{id:'editor'}],skills:[]},...patch});
  beat();
  const operation=(node,kind='probe',user=owner)=>fleet.submit({nodes:[node],kind},user).ids[0];
  const schedule=(key,user=owner,limit=3)=>{
    const plan={...draft,agent:'main',zone:'UTC',time:'09:00',days:[1,2,3,4,5,6,7],limit};
    return s.create(user,{...plan,confirm:true,expectedNextAt:s.preview(user,plan).slots[0]},key);
  };
  const file=(user=owner,kind='knowledge')=>access.upload(user,{name:'private.md',kind,department:'office',
    data:Buffer.from('private document').toString('base64')}).id;
  return {...ctx,fleet,s,templates,flows,beat,operation,schedule,file};
}

test('account-only pools can withdraw all waiting jobs without altering other owners or finished results',t=>{
  const {p,access,owner,peer,preview,stop,job,claim,finish}=fixture(t,false);
  assert.deepEqual(preview().impact,empty);
  p.heartbeat({id:'a',slots:3,tags:[],agents:['main'],cpu:1,memory:4,running:[],mock:false});
  const done=job();
  finish(claim());
  const inFlight=job(),running=claim();
  const queue=Array.from({length:225},()=>job());
  const other=job(peer),unrelated=p.create(task).id;
  assert.deepEqual(preview().impact,{...empty,queued:queue.length,running:1});
  stop();
  assert.equal(access.identity(owner.id),null);
  assert.equal(p.get(done).status,'succeeded');
  assert.equal(p.get(other).status,'queued');
  assert.equal(p.get(unrelated).status,'queued');
  assert.equal(p.get(inFlight).status,'running');
  assert.equal(p.sql("SELECT count(*) n FROM jobs WHERE status='cancelled'").get().n,queue.length);
  finish(running,{ok:false});
  assert.throws(()=>p.action(inFlight,'retry'),{status:409});
  assert.deepEqual(preview().impact,empty);
});

test('grants, scheduled jobs and trials count once, including finished plans with an unclaimed final job',t=>{
  const {p,access,owner,peer,s,templates,preview,stop,job,claim,finish,advance,schedule,file}=fixture(t);
  const [n]=p.nodes();
  const targets=['main','editor'].map(agent=>({node:'a',agent,version:trialVersion(n,agent)}));
  const {items}=startTrials(p,owner,{targets,confirm:true},'private-request');
  const running=claim();
  assert.equal(running.id,items[0].jobId);
  const plain=job(),other=job(peer);
  const active=schedule('active'),last=schedule('last',owner,1),paused=schedule('pause'),archived=schedule('archive');
  s.change(owner,paused.id,'pause',{revision:paused.revision});
  s.change(owner,archived.id,'archive',{revision:archived.revision});
  const peerSchedule=schedule('peer',peer);
  const docs=[file(),file(owner,'file')];
  file(peer);
  const template=templates.create(owner,draft);
  templates.create(peer,draft);
  advance(5000);s.tick();
  const detail=plan=>s.detail(master,plan.id);
  assert.equal(detail(last).status,'finished');
  const due=[active,last].map(plan=>detail(plan).runs[0].jobId);
  const expected={...empty,queued:4,running:1,plans:3,templates:1,files:2};
  const before=preview(),otherBefore=preview(peer);
  assert.deepEqual(before.impact,expected);
  // Legacy source links remain sufficient if a redundant grant is absent.
  for(const id of [items[1].jobId,due[0]])p.sql('DELETE FROM grants WHERE job=?').run(id);
  assert.deepEqual(preview(),before);
  stop();
  assert.equal(p.get(other).status,'queued');
  assert.equal(detail(peerSchedule).status,'active');
  assert.deepEqual(preview(peer),otherBefore);
  for(const id of [items[1].jobId,plain,...due])assert.equal(p.get(id).status,'cancelled');
  for(const plan of [active,last,paused,archived])assert.equal(detail(plan).status,'archived');
  assert.equal(p.sql('SELECT waitingUntil FROM trial_items WHERE jobId=?').get(items[1].jobId).waitingUntil,null);
  for(const id of due)assert.equal(p.sql('SELECT waitingUntil FROM schedule_runs WHERE jobId=?').get(id).waitingUntil,null);
  const audits=action=>p.sql('SELECT count(*) n FROM audits WHERE action=?').get(action).n;
  assert.equal(audits('身份停用归档定时派单'),3);
  assert.equal(audits('撤回排队中的定时任务'),2);
  assert.deepEqual(preview().impact,{...empty,files:2,templates:1,running:1});
  finish(running);
  assert.equal(p.get(running.id).status,'succeeded');
  assert.equal(p.trials.successes().length,1);
  for(const id of docs)assert.equal(access.read(master,id).owner,owner.id);
  assert.equal(p.sql('SELECT owner FROM job_templates WHERE id=?').get(template.id).owner,owner.id);
  assert.throws(()=>templates.get(owner,template.id),{status:403});
  offboard(p,owner.id);
  assert.equal(audits('身份停用归档定时派单'),3);
});

test('workflow steps survive in flight even when the flow was cancelled first, but never advance after offboarding',t=>{
  const {p,owner,peer,flows,preview,stop,claim,finish}=fixture(t);
  const start=(user=owner)=>flows.start({name:'private flow',steps:[task,task]},user.id).id;
  const state=id=>p.sql('SELECT status,step,jobId FROM workflows WHERE id=?').get(id);
  const completed=start();
  finish(claim());flows.tick();finish(claim());flows.tick();
  assert.equal(state(completed).status,'succeeded');
  const review=start();
  finish(claim(),{uncertain:true});flows.tick();
  assert.equal(state(review).status,'review');
  const previouslyCancelled=start(),first=claim();
  flows.cancel(previouslyCancelled);
  const running=start(),second=claim();
  const between=start();
  finish(claim()); // successful but no workflow tick yet
  const queued=start(),other=start(peer);
  const before=preview();
  assert.deepEqual(before.impact,{...empty,running:2,queued:1,workflows:4});
  stop();
  assert.equal(state(completed).status,'succeeded');
  assert.equal(state(other).status,'running');
  assert.equal(p.get(state(other).jobId).status,'queued');
  assert.equal(p.get(state(queued).jobId).status,'cancelled');
  assert.equal(p.get(state(review).jobId).status,'review');
  for(const id of [first.id,second.id])assert.equal(p.get(id).status,'running');
  assert.deepEqual(preview().impact,{...empty,running:2});
  finish(first);finish(second);flows.tick();
  for(const id of [previouslyCancelled,running,review,between,queued]){
    assert.equal(state(id).status,'cancelled');
    assert.equal(state(id).step,1);
  }
  assert.throws(()=>p.action(state(review).jobId,'retry'),{status:409});
  assert.deepEqual(preview().impact,empty);
});

test('pending and queued operations are stopped, review remains unresolved, in-flight commands can report',t=>{
  const {p,owner,peer,fleet,operation,beat,preview,stop}=fixture(t);
  for(const node of ['b','c','d','e','f'])beat(node);
  const awaiting=operation('a','backup'),queued=operation('b'),sent=operation('c'),review=operation('d');
  const other=operation('e','backup',peer),done=operation('f');
  const state=id=>p.sql('SELECT status FROM operations WHERE id=?').get(id).status;
  assert.equal(beat('c').command.id,sent);
  assert.equal(beat('d').command.id,review);
  assert.equal(beat('f').command.id,done);
  beat('f',{receipt:{id:done,ok:true,message:'private command result'}});
  p.sql('UPDATE operations SET updatedAt=updatedAt-? WHERE id=?').run(16*60_000,review);
  fleet.expire();
  assert.equal(state(review),'review');
  const before=preview();
  assert.deepEqual(before.impact,{...empty,operations:2,runningOperations:1});
  fleet.decide(awaiting,'approve',master);
  assert.deepEqual(preview().impact,before.impact);
  assert.notEqual(preview().fingerprint,before.fingerprint);
  const stillPending=operation('f','backup',owner);
  assert.equal(preview().impact.operations,3);
  stop();
  for(const id of [awaiting,queued,stillPending])assert.equal(state(id),'cancelled');
  assert.equal(state(sent),'running');
  assert.equal(state(other),'pending');
  assert.equal(state(review),'review');
  assert.equal(state(done),'done');
  assert.equal(beat('c',{receipt:{id:sent,ok:true,message:'private command result'}}).ack,sent);
  assert.equal(state(sent),'done');
  assert.deepEqual(preview().impact,empty);
});

test('matching counts cannot mask replacement IDs, plan revisions or another attempt, and heartbeats never invalidate a preview',t=>{
  const {p,access,owner,peer,s,templates,beat,preview,advance,schedule,file,job,claim,finish}=fixture(t);
  const change=fn=>{
    const before=preview();
    fn();
    const after=preview();
    assert.deepEqual(after.impact,before.impact);
    assert.notEqual(after.fingerprint,before.fingerprint);
  };
  const id=job();
  change(()=>{p.action(id,'cancel');job();});
  const doc=file();
  change(()=>{access.remove(owner,doc);file();});
  const template=templates.create(owner,draft);
  change(()=>{templates.remove(owner,template.id);templates.create(owner,draft);});
  const plan=schedule('future');
  change(()=>{
    const paused=s.change(owner,plan.id,'pause',{revision:plan.revision});
    s.change(owner,plan.id,'resume',{revision:paused.revision,confirm:true,expectedNextAt:paused.slots[0]});
  });
  const work=claim();
  const before=preview();
  assert.match(before.fingerprint,/^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(before).sort(),['fingerprint','impact']);
  assert.ok(!JSON.stringify(before).includes('private'));
  const expiry=()=>p.sql('SELECT expires FROM jobs WHERE id=?').get(work.id).expires;
  const initialExpiry=expiry();
  advance(3000);
  beat('a',{running:[{id:work.id,lease:work.lease}]});
  job(peer);file(peer);schedule('other',peer);
  assert.ok(expiry()>initialExpiry);
  assert.deepEqual(preview(),before);
  change(()=>{
    finish(work,{ok:false});
    p.action(work.id,'retry');
    assert.equal(claim().id,work.id);
  });
});

test('an error midway through withdrawal rolls back the identity, jobs, plans, operations and existing audits',t=>{
  const {p,access,owner,s,operation,schedule,preview,job,stop}=fixture(t);
  const queued=job(),plan=schedule('rollback'),op=operation('a','backup');
  const before=preview();
  const count=()=>p.sql('SELECT count(*) n FROM audits').get().n;
  const audits=count();
  p.db.exec(`CREATE TRIGGER block_stop BEFORE UPDATE OF status ON operations
    WHEN NEW.status='cancelled' BEGIN SELECT RAISE(ABORT,'injected'); END`);
  assert.throws(stop,/injected/);
  assert.deepEqual(preview(),before);
  assert.deepEqual(access.identity(owner.id),owner);
  assert.equal(s.detail(owner,plan.id).status,'active');
  assert.equal(p.get(queued).status,'queued');
  assert.equal(p.sql('SELECT status FROM operations WHERE id=?').get(op).status,'pending');
  assert.equal(count(),audits);
});

test('persisted plans and workflow cursors can be retired even with optional services detached',t=>{
  const {p,owner,s,flows,schedule,advance,preview,stop}=fixture(t);
  const plan=schedule('prior');
  advance(5000);s.tick();
  const run=s.detail(owner,plan.id).runs[0];
  const flow=flows.start({name:'private',steps:[task,task]},owner.id);
  const step=p.sql('SELECT jobId FROM workflows WHERE id=?').get(flow.id);
  p.schedules=undefined;
  p.workflows=undefined;
  p.db.exec('DROP TABLE workflow_jobs');
  assert.deepEqual(preview().impact,{...empty,queued:2,workflows:1,plans:1});
  stop();
  assert.equal(p.get(run.jobId).status,'cancelled');
  assert.equal(p.get(step.jobId).status,'cancelled');
  assert.equal(s.detail(master,plan.id).status,'archived');
  assert.equal(p.sql('SELECT waitingUntil FROM schedule_runs WHERE jobId=?').get(run.jobId).waitingUntil,null);
  assert.equal(p.sql('SELECT status FROM workflows WHERE id=?').get(flow.id).status,'cancelled');
  assert.deepEqual(preview().impact,empty);
});

test('an intervening review decision invalidates confirmation before the workflow cursor catches up',t=>{
  const {p,access,owner,flows,claim,finish,preview}=fixture(t);
  flows.start({name:'review',steps:[task,task]},owner.id);
  const work=claim();
  finish(work,{uncertain:true});
  flows.tick();
  const before=access.lifecycle(owner.id,master);
  assert.deepEqual(before.impact,{...empty,workflows:1});
  p.resolve(work.id,{note:'已核对执行结果',expectedAttempt:1},master.id);
  assert.deepEqual(preview().impact,before.impact);
  assert.throws(()=>access.revoke(owner.id,master,{confirmId:owner.id,version:before.version,
    confirmation:before.confirmation}),{status:409});
  assert.equal(access.active(owner.id),true);
});
